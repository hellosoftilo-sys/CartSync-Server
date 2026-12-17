import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  Role,
  SalesChannel,
  StockMovementType,
} from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/common/decorators/index.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { PermissionsService } from '../../../core/modules/permissions/permissions.service.js';
import { MarketingService } from '../../../core/modules/marketing/marketing.service.js';
import { LoyaltyService } from '../../../core/modules/loyalty/loyalty.service.js';
import { StorefrontService } from '../../../core/modules/storefront/storefront.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import {
  CreateOnlineOrderDto,
  OrderItemInputDto,
  PosCheckoutDto,
  QueryOrdersDto,
  SplitPaymentEntryDto,
  UpdateOrderStatusDto,
} from './dto/orders.dto.js';
import { CreateOrderExchangeDto } from './dto/create-order-exchange.dto.js';

const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING]: [
    OrderStatus.CONFIRMED,
    OrderStatus.PACKED,
    OrderStatus.SHIPPED,
    OrderStatus.CANCELLED,
  ],
  [OrderStatus.CONFIRMED]: [
    OrderStatus.PACKED,
    OrderStatus.SHIPPED,
    OrderStatus.CANCELLED,
  ],
  [OrderStatus.PACKED]: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
  [OrderStatus.SHIPPED]: [
    OrderStatus.DELIVERED,
    OrderStatus.EXCHANGED,
    OrderStatus.RETURNED,
  ],
  [OrderStatus.DELIVERED]: [OrderStatus.EXCHANGED, OrderStatus.RETURNED],
  [OrderStatus.COMPLETED]: [OrderStatus.EXCHANGED, OrderStatus.RETURNED],
  [OrderStatus.EXCHANGED]: [OrderStatus.RETURNED],
  [OrderStatus.CANCELLED]: [],
  [OrderStatus.RETURNED]: [],
};

const RESERVED_STATES = new Set<OrderStatus>([
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
]);

const FULFILLED_STATES = new Set<OrderStatus>([
  OrderStatus.COMPLETED,
  OrderStatus.SHIPPED,
  OrderStatus.DELIVERED,
  OrderStatus.EXCHANGED,
]);

const ORDER_DETAIL_INCLUDE = {
  branch: { select: { id: true, name: true, code: true } },
  customer: true,
  items: true,
} as const;

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly customersService: CustomersService,
    private readonly permissionsService: PermissionsService,
    @Optional() private readonly marketingService?: MarketingService,
    @Optional() private readonly storefrontService?: StorefrontService,
    @Optional() private readonly loyaltyService?: LoyaltyService,
  ) {}

  private roundMoney(value: number): number {
    return Number(value.toFixed(2));
  }

  private parseAndValidateSoldAt(soldAt?: string): Date | undefined {
    if (!soldAt) return undefined;
    const parsed = new Date(soldAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException('Invalid soldAt timestamp');
    }
    const now = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    if (parsed.getTime() > now) {
      throw new BadRequestException('soldAt cannot be in the future');
    }
    if (now - parsed.getTime() > sevenDaysMs) {
      throw new BadRequestException('soldAt cannot be older than 7 days');
    }
    return parsed;
  }

  private async generateInvoiceNo(
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    const now = new Date();
    const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const prefix = `INV-${ym}-`;

    const latest = await tx.order.findFirst({
      where: { invoiceNo: { startsWith: prefix } },
      orderBy: { invoiceNo: 'desc' },
      select: { invoiceNo: true },
    });

    const lastSeq = latest
      ? Number.parseInt(latest.invoiceNo.slice(prefix.length), 10) || 0
      : 0;
    const nextSeq = String(lastSeq + 1).padStart(4, '0');
    return `${prefix}${nextSeq}`;
  }

  private async prepareOrderItems(
    tx: Prisma.TransactionClient,
    items: OrderItemInputDto[],
  ) {
    const variantIds = [...new Set(items.map((item) => item.variantId))];
    const variants = await tx.productVariant.findMany({
      where: { id: { in: variantIds } },
      include: { product: { select: { name: true, isActive: true } } },
    });

    const variantMap = new Map(variants.map((v) => [v.id, v]));
    const aggregatedQty = new Map<string, number>();

    let subtotal = 0;
    const preparedItems: Prisma.OrderItemCreateWithoutOrderInput[] = [];

    for (const item of items) {
      const variant = variantMap.get(item.variantId);
      if (!variant || !variant.product.isActive) {
        throw new NotFoundException(
          `Active product variant "${item.variantId}" not found`,
        );
      }

      const unitPrice =
        item.unitPrice ?? Number(variant.discountPrice ?? variant.sellingPrice);
      const itemDiscount = item.discount ?? 0;
      const lineTotal = this.roundMoney(
        Math.max(0, unitPrice * item.quantity - itemDiscount),
      );

      subtotal = this.roundMoney(subtotal + lineTotal);
      aggregatedQty.set(
        variant.id,
        (aggregatedQty.get(variant.id) ?? 0) + item.quantity,
      );

      preparedItems.push({
        variant: { connect: { id: variant.id } },
        productName: variant.product.name,
        variantName: variant.name,
        sku: variant.sku,
        quantity: item.quantity,
        unitCost: Number(variant.costPrice),
        unitPrice,
        discount: itemDiscount,
        totalPrice: lineTotal,
      });
    }

    return { subtotal, preparedItems, aggregatedQty };
  }

  private computePaymentAmounts(params: {
    grandTotal: number;
    paymentMethod: PaymentMethod;
    paidAmount?: number;
    paymentDetails?: SplitPaymentEntryDto[];
  }) {
    const { grandTotal, paymentMethod, paymentDetails } = params;
    let paidAmount = params.paidAmount;

    if (paymentMethod === PaymentMethod.SPLIT) {
      if (!paymentDetails || paymentDetails.length === 0) {
        throw new BadRequestException(
          'paymentDetails is required when paymentMethod is SPLIT',
        );
      }
      paidAmount = this.roundMoney(
        paymentDetails.reduce((sum, entry) => sum + entry.amount, 0),
      );
    } else if (paymentMethod === PaymentMethod.DUE) {
      paidAmount = paidAmount ?? 0;
    } else if (paymentMethod === PaymentMethod.COD) {
      paidAmount = paidAmount ?? 0;
    } else {
      paidAmount = paidAmount ?? grandTotal;
    }

    const changeAmount = this.roundMoney(Math.max(0, paidAmount - grandTotal));
    const appliedPaid = this.roundMoney(Math.min(paidAmount, grandTotal));
    const dueAmount = this.roundMoney(Math.max(0, grandTotal - appliedPaid));

    let paymentStatus: PaymentStatus = PaymentStatus.PAID;
    if (dueAmount > 0) {
      paymentStatus =
        appliedPaid > 0 ? PaymentStatus.PARTIAL : PaymentStatus.UNPAID;
    }

    return {
      paidAmount: appliedPaid,
      changeAmount,
      dueAmount,
      paymentStatus,
    };
  }

  /**
   * High-speed POS counter checkout:
   * - Resolves/creates optional customer
   * - Snapshots item prices & unitCost
   * - Deducts branch inventory via StockMovementType.POS_SALE
   * - Updates Customer.dueBalance when dueAmount > 0
   */
  async posCheckout(
    dto: PosCheckoutDto,
    actorOrId?: AuthenticatedUser | string,
    onDuplicate?: () => void,
  ) {
    if (dto.clientOrderId) {
      const existingOrder = await this.prisma.order.findUnique({
        where: { clientOrderId: dto.clientOrderId },
        include: ORDER_DETAIL_INCLUDE,
      });
      if (existingOrder) {
        onDuplicate?.();
        return existingOrder;
      }
    }

    const soldAtDate = this.parseAndValidateSoldAt(dto.soldAt);
    const isOfflineSynced = Boolean(soldAtDate || dto.offlineReceiptNo);
    const allowNegativeStock = Boolean(
      dto.clientOrderId || soldAtDate || dto.offlineReceiptNo,
    );

    const actorId = typeof actorOrId === 'string' ? actorOrId : actorOrId?.id;
    const actorRole =
      typeof actorOrId === 'string' ? undefined : actorOrId?.role;

    const hasManualDiscount =
      (dto.discountAmount ?? 0) > 0 ||
      ((dto as { discountPercent?: number }).discountPercent ?? 0) > 0 ||
      dto.items.some((item) => (item.discount ?? 0) > 0);

    if (hasManualDiscount && actorRole !== Role.SUPER_ADMIN) {
      const canApplyDiscount = actorId
        ? await this.permissionsService.hasAllPermissions(actorId, [
            'pos.apply_discount',
          ])
        : false;
      if (!canApplyDiscount) {
        throw new ForbiddenException(
          'You do not have permission to apply manual discounts',
        );
      }
    }

    try {
      const order = await this.prisma.$transaction(
        async (tx) => {
          const [branch, customer, prepared] = await Promise.all([
          tx.branch.findUnique({
            where: { id: dto.branchId },
            select: { id: true, isActive: true },
          }),
          this.customersService.resolveCustomerInTx(tx, {
            customerId: dto.customerId,
            phone: dto.customerPhone,
            name: dto.customerName,
          }),
          this.prepareOrderItems(tx, dto.items),
        ]);

        if (!branch || !branch.isActive) {
          throw new NotFoundException(
            `Active branch "${dto.branchId}" not found`,
          );
        }

        const { subtotal, preparedItems, aggregatedQty } = prepared;

        let couponDiscountAmount = 0;
        let appliedCouponCode: string | null = null;
        if (dto.couponCode?.trim()) {
          if (!this.marketingService) {
            throw new BadRequestException('Coupon redemption is unavailable');
          }
          const redeemed = await this.marketingService.redeemCouponInTx(
            tx,
            dto.couponCode,
            subtotal,
          );
          couponDiscountAmount = redeemed.discountAmount;
          appliedCouponCode = redeemed.code;
        }

        const manualDiscountAmount = dto.discountAmount ?? 0;
        const baseDiscountAmount = this.roundMoney(
          manualDiscountAmount + couponDiscountAmount,
        );

        const retentionPlan = this.loyaltyService
          ? await this.loyaltyService.prepareCheckoutRetentionInTx(tx, {
              customer,
              subtotal,
              baseDiscountAmount,
              redeemPoints: dto.redeemPoints,
              referralCode: dto.referralCode,
            })
          : null;

        const loyaltyDiscount = retentionPlan?.loyaltyDiscount ?? 0;
        const referralDiscount = retentionPlan?.referralDiscount ?? 0;
        const discountAmount = this.roundMoney(
          baseDiscountAmount + loyaltyDiscount + referralDiscount,
        );
        const taxAmount = dto.taxAmount ?? 0;
        const grandTotal = this.roundMoney(
          Math.max(0, subtotal - discountAmount + taxAmount),
        );

        const paymentMethod = dto.paymentMethod ?? PaymentMethod.CASH;
        const payment = this.computePaymentAmounts({
          grandTotal,
          paymentMethod,
          paidAmount: dto.paidAmount,
          paymentDetails: dto.paymentDetails,
        });

        if (payment.dueAmount > 0 && !customer) {
          throw new BadRequestException(
            'A customer (customerId or customerPhone) is required for due or partial POS sales',
          );
        }

        const invoiceNo = await this.generateInvoiceNo(tx);

        const postValidationWrites: Promise<unknown>[] = [
          ...aggregatedQty.entries(),
        ].map(([variantId, quantity]) =>
          this.inventoryService.applyMovementInTx(tx, {
            branchId: dto.branchId,
            variantId,
            type: StockMovementType.POS_SALE,
            quantity,
            referenceId: invoiceNo,
            note: `POS sale ${invoiceNo}`,
            createdById: actorId,
            allowNegativeStock,
          }),
        );

        if (customer && payment.dueAmount > 0) {
          postValidationWrites.push(
            tx.customer.update({
              where: { id: customer.id },
              data: { dueBalance: { increment: payment.dueAmount } },
            }),
          );
        }

        if (!retentionPlan && customer && payment.paidAmount > 0) {
          const earnedPts = Math.floor(payment.paidAmount / 100);
          if (earnedPts > 0) {
            postValidationWrites.push(
              tx.customer.update({
                where: { id: customer.id },
                data: { loyaltyPts: { increment: earnedPts } },
              }),
            );
          }
        }

        await Promise.all(postValidationWrites);

        const createdOrder = await tx.order.create({
          data: {
            invoiceNo,
            clientOrderId: dto.clientOrderId,
            offlineReceiptNo: dto.offlineReceiptNo,
            isOfflineSynced,
            channel: SalesChannel.POS,
            status: OrderStatus.COMPLETED,
            branchId: dto.branchId,
            customerId: customer?.id,
            subtotal,
            discountAmount,
            taxAmount,
            deliveryCharge: 0,
            grandTotal,
            paidAmount: payment.paidAmount,
            changeAmount: payment.changeAmount,
            dueAmount: payment.dueAmount,
            paymentMethod,
            paymentStatus: payment.paymentStatus,
            paymentDetails: dto.paymentDetails as unknown as
              Prisma.InputJsonValue | undefined,
            couponCode: appliedCouponCode,
            pointsEarned: retentionPlan?.pointsEarned ?? 0,
            pointsRedeemed: retentionPlan?.pointsRedeemed ?? 0,
            loyaltyDiscount,
            nextVisitVoucherCode: retentionPlan?.nextVisitVoucherCode ?? null,
            nextVisitVoucherExpiry:
              retentionPlan?.nextVisitVoucherExpiry ?? null,
            note: dto.note,
            createdById: actorId,
            ...(soldAtDate ? { createdAt: soldAtDate } : {}),
            items: { create: preparedItems },
          },
          include: ORDER_DETAIL_INCLUDE,
        });

        if (retentionPlan && this.loyaltyService) {
          const payableAmount = this.roundMoney(
            Math.max(0, subtotal - discountAmount),
          );
          await this.loyaltyService.finalizeCheckoutRetentionInTx(tx, {
            customer,
            orderId: createdOrder.id,
            invoiceNo,
            payableAmount,
            plan: retentionPlan,
          });
        }

        return createdOrder;
      },
      { maxWait: 10_000, timeout: 25_000 },
    );
      this.storefrontService?.clearCatalogCache();
      return order;
    } catch (error) {
      if (
        dto.clientOrderId &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existingOrder = await this.prisma.order.findUnique({
          where: { clientOrderId: dto.clientOrderId },
          include: ORDER_DETAIL_INCLUDE,
        });
        if (existingOrder) {
          onDuplicate?.();
          return existingOrder;
        }
      }
      throw error;
    }
  }

  /**
   * Find an active online-fulfillment branch that has sufficient available stock
   * for all requested variants.
   */
  private async selectFulfillmentBranch(
    tx: Prisma.TransactionClient,
    aggregatedQty: Map<string, number>,
    preferredBranchId?: string,
  ): Promise<string> {
    if (preferredBranchId) {
      const branch = await tx.branch.findUnique({
        where: { id: preferredBranchId },
        select: { id: true, isActive: true, isOnlineFulfillment: true },
      });
      if (!branch || !branch.isActive || !branch.isOnlineFulfillment) {
        throw new BadRequestException(
          `Branch "${preferredBranchId}" is not an active online fulfillment branch`,
        );
      }
      return branch.id;
    }

    const candidates = await tx.branch.findMany({
      where: { isActive: true, isOnlineFulfillment: true },
      include: {
        inventories: {
          where: { variantId: { in: [...aggregatedQty.keys()] } },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    for (const branch of candidates) {
      const invMap = new Map(
        branch.inventories.map((inv) => [
          inv.variantId,
          inv.stockQty - inv.reservedQty,
        ]),
      );
      const canFulfillAll = [...aggregatedQty.entries()].every(
        ([variantId, qty]) => (invMap.get(variantId) ?? 0) >= qty,
      );
      if (canFulfillAll) {
        return branch.id;
      }
    }

    throw new BadRequestException(
      'No active online fulfillment branch has sufficient available stock for all items',
    );
  }

  /**
   * Create an E-Commerce order:
   * - Selects or validates online fulfillment branch
   * - Reserves stock via StockMovementType.ONLINE_RESERVE
   * - Creates Order in PENDING status
   */
  async createOnlineOrder(dto: CreateOnlineOrderDto, actorId?: string) {
    const order = await this.prisma.$transaction(
      async (tx) => {
        const { subtotal, preparedItems, aggregatedQty } =
          await this.prepareOrderItems(tx, dto.items);

        const branchId = await this.selectFulfillmentBranch(
          tx,
          aggregatedQty,
          dto.branchId,
        );

        const customer = await this.customersService.resolveCustomerInTx(tx, {
          phone: dto.customerPhone,
          name: dto.customerName,
          email: dto.customerEmail,
          address: dto.shippingInfo.address,
        });

        const discountAmount = dto.discountAmount ?? 0;
        const taxAmount = dto.taxAmount ?? 0;
        const deliveryCharge = dto.deliveryCharge ?? 0;
        const grandTotal = this.roundMoney(
          Math.max(0, subtotal - discountAmount + taxAmount + deliveryCharge),
        );

        const paymentMethod = dto.paymentMethod ?? PaymentMethod.COD;
        const payment = this.computePaymentAmounts({
          grandTotal,
          paymentMethod,
          paidAmount: dto.paidAmount,
          paymentDetails: dto.paymentDetails,
        });

        const invoiceNo = await this.generateInvoiceNo(tx);

        for (const [variantId, quantity] of aggregatedQty.entries()) {
          await this.inventoryService.applyMovementInTx(tx, {
            branchId,
            variantId,
            type: StockMovementType.ONLINE_RESERVE,
            quantity,
            referenceId: invoiceNo,
            note: `Online order ${invoiceNo} reserved`,
            createdById: actorId,
          });
        }

        return tx.order.create({
          data: {
            invoiceNo,
            channel: SalesChannel.ONLINE,
            status: OrderStatus.PENDING,
            branchId,
            customerId: customer?.id,
            subtotal,
            discountAmount,
            taxAmount,
            deliveryCharge,
            grandTotal,
            paidAmount: payment.paidAmount,
            changeAmount: payment.changeAmount,
            dueAmount: payment.dueAmount,
            paymentMethod,
            paymentStatus: payment.paymentStatus,
            paymentDetails: dto.paymentDetails as unknown as
              Prisma.InputJsonValue | undefined,
            shippingInfo: dto.shippingInfo as unknown as Prisma.InputJsonValue,
            note: dto.note,
            createdById: actorId,
            items: { create: preparedItems },
          },
          include: {
            branch: { select: { id: true, name: true, code: true } },
            customer: true,
            items: true,
          },
        });
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    this.storefrontService?.clearCatalogCache();
    return order;
  }

  /**
   * Transition an order through its omnichannel lifecycle, synchronizing
   * stock reservations, fulfillment deductions, cancellations, and returns.
   */
  async updateStatus(id: string, dto: UpdateOrderStatusDto, actorId?: string) {
    const updated = await this.prisma.$transaction(
      async (tx) => {
        const order = await tx.order.findUnique({
          where: { id },
          include: { items: true },
        });
        if (!order) {
          throw new NotFoundException(`Order "${id}" not found`);
        }

        const allowed = ALLOWED_TRANSITIONS[order.status] ?? [];
        if (!allowed.includes(dto.status)) {
          throw new BadRequestException(
            `Cannot transition order from ${order.status} to ${dto.status}`,
          );
        }

        const aggregatedQty = new Map<string, number>();
        for (const item of order.items) {
          aggregatedQty.set(
            item.variantId,
            (aggregatedQty.get(item.variantId) ?? 0) + item.quantity,
          );
        }

        if (
          RESERVED_STATES.has(order.status) &&
          dto.status === OrderStatus.SHIPPED
        ) {
          for (const [variantId, quantity] of aggregatedQty.entries()) {
            await this.inventoryService.applyMovementInTx(tx, {
              branchId: order.branchId,
              variantId,
              type: StockMovementType.ONLINE_FULFILL,
              quantity,
              referenceId: order.invoiceNo,
              note: dto.note ?? `Order ${order.invoiceNo} shipped`,
              createdById: actorId,
            });
          }
        } else if (
          RESERVED_STATES.has(order.status) &&
          dto.status === OrderStatus.CANCELLED
        ) {
          for (const [variantId, quantity] of aggregatedQty.entries()) {
            await this.inventoryService.applyMovementInTx(tx, {
              branchId: order.branchId,
              variantId,
              type: StockMovementType.ONLINE_RELEASE,
              quantity,
              referenceId: order.invoiceNo,
              note: dto.note ?? `Order ${order.invoiceNo} cancelled`,
              createdById: actorId,
            });
          }
        } else if (
          FULFILLED_STATES.has(order.status) &&
          dto.status === OrderStatus.RETURNED
        ) {
          for (const [variantId, quantity] of aggregatedQty.entries()) {
            await this.inventoryService.applyMovementInTx(tx, {
              branchId: order.branchId,
              variantId,
              type: StockMovementType.ONLINE_RETURN,
              quantity,
              referenceId: order.invoiceNo,
              note: dto.note ?? `Order ${order.invoiceNo} returned`,
              createdById: actorId,
            });
          }

          if (order.customerId && Number(order.dueAmount) > 0) {
            await tx.customer.update({
              where: { id: order.customerId },
              data: { dueBalance: { decrement: Number(order.dueAmount) } },
            });
          }
        }

        const nextPaymentStatus =
          dto.status === OrderStatus.RETURNED && Number(order.paidAmount) > 0
            ? PaymentStatus.REFUNDED
            : dto.status === OrderStatus.RETURNED
              ? PaymentStatus.UNPAID
              : order.paymentStatus;

        return tx.order.update({
          where: { id },
          data: {
            status: dto.status,
            paymentStatus: nextPaymentStatus,
            dueAmount:
              dto.status === OrderStatus.RETURNED ? 0 : order.dueAmount,
            note: dto.note ?? order.note,
          },
          include: {
            branch: { select: { id: true, name: true, code: true } },
            customer: true,
            items: true,
          },
        });
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    this.storefrontService?.clearCatalogCache();
    return updated;
  }

  async findAll(query: QueryOrdersDto) {
    const {
      page,
      limit,
      search,
      branchId,
      channel,
      status,
      paymentStatus,
      customerId,
    } = query;
    const where: Prisma.OrderWhereInput = {};

    if (branchId) where.branchId = branchId;
    if (channel) where.channel = channel;
    if (status) where.status = status;
    if (paymentStatus) where.paymentStatus = paymentStatus;
    if (customerId) where.customerId = customerId;
    if (search) {
      where.OR = [
        { invoiceNo: { contains: search, mode: 'insensitive' } },
        { customer: { name: { contains: search, mode: 'insensitive' } } },
        { customer: { phone: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          branch: { select: { id: true, name: true, code: true } },
          customer: { select: { id: true, name: true, phone: true } },
          _count: { select: { items: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        customer: true,
        items: true,
      },
    });
    if (!order) {
      throw new NotFoundException(`Order "${id}" not found`);
    }
    return order;
  }

  async findByInvoiceNo(invoiceNo: string) {
    const order = await this.prisma.order.findUnique({
      where: { invoiceNo: invoiceNo.trim() },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        customer: true,
        items: true,
      },
    });
    if (!order) {
      throw new NotFoundException(`Order "${invoiceNo}" not found`);
    }
    return order;
  }

  /**
   * Process an atomic item exchange or partial/full return against an existing order:
   * - Validates returnable quantities (supports cross-branch returns)
   * - Restocks RESELLABLE items (RETURN_IN) or logs DAMAGED items (DAMAGE, qty 0)
   * - Deducts replacement garments at the processing branch (EXCHANGE_OUT)
   * - Settles net price difference (extra payment, customer due reduction, or refund)
   * - Records an OrderExchange audit entry and updates Order status
   */
  async processExchangeOrReturn(
    orderId: string,
    dto: CreateOrderExchangeDto,
    userId?: string,
  ) {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          include: { items: true, customer: true },
        });
        if (!order) {
          throw new NotFoundException(`Order "${orderId}" not found`);
        }
        if (!FULFILLED_STATES.has(order.status)) {
          throw new BadRequestException(
            `Order "${order.invoiceNo}" in status ${order.status} cannot be exchanged or returned`,
          );
        }

        const branch = await tx.branch.findUnique({
          where: { id: dto.branchId },
          select: { id: true, name: true, code: true, isActive: true },
        });
        if (!branch || !branch.isActive) {
          throw new NotFoundException(
            `Active branch "${dto.branchId}" not found`,
          );
        }

        // 1. Validate returnable quantities
        const orderItemMap = new Map(
          order.items.map((item) => [item.id, item]),
        );
        const requestedQtyByOrderItem = new Map<string, number>();

        for (const returnItem of dto.returnItems) {
          const originalItem = orderItemMap.get(returnItem.orderItemId);
          if (!originalItem) {
            throw new BadRequestException(
              `Order item "${returnItem.orderItemId}" does not belong to order "${order.invoiceNo}"`,
            );
          }
          if (originalItem.variantId !== returnItem.variantId) {
            throw new BadRequestException(
              `Variant "${returnItem.variantId}" does not match order item "${returnItem.orderItemId}"`,
            );
          }

          const nextRequested =
            (requestedQtyByOrderItem.get(originalItem.id) ?? 0) +
            returnItem.quantity;
          const remainingReturnable =
            originalItem.quantity - originalItem.returnedQty;

          if (nextRequested > remainingReturnable) {
            throw new BadRequestException(
              `Cannot return ${nextRequested} unit(s) of "${originalItem.sku}"; only ${remainingReturnable} returnable unit(s) remaining`,
            );
          }
          requestedQtyByOrderItem.set(originalItem.id, nextRequested);
        }

        // Step A â€” Restock or Quarantine Returned Garments
        for (const [orderItemId, qty] of requestedQtyByOrderItem.entries()) {
          await tx.orderItem.update({
            where: { id: orderItemId },
            data: { returnedQty: { increment: qty } },
          });
        }

        let returnCredit = 0;
        const returnedItemsReceipt: Array<{
          orderItemId: string;
          variantId: string;
          productName: string;
          variantName: string;
          sku: string;
          quantity: number;
          unitPrice: number;
          lineCredit: number;
          condition: string;
          reason?: string;
        }> = [];

        for (const returnItem of dto.returnItems) {
          const originalItem = orderItemMap.get(returnItem.orderItemId)!;
          const unitPrice = Number(originalItem.unitPrice);
          const lineCredit = this.roundMoney(returnItem.quantity * unitPrice);
          returnCredit = this.roundMoney(returnCredit + lineCredit);

          if (returnItem.condition === 'RESELLABLE') {
            const updatedInv = await tx.branchInventory.upsert({
              where: {
                branchId_variantId: {
                  branchId: dto.branchId,
                  variantId: returnItem.variantId,
                },
              },
              create: {
                branchId: dto.branchId,
                variantId: returnItem.variantId,
                stockQty: returnItem.quantity,
                reservedQty: 0,
              },
              update: {
                stockQty: { increment: returnItem.quantity },
              },
            });

            await tx.stockLedger.create({
              data: {
                branchId: dto.branchId,
                variantId: returnItem.variantId,
                type: StockMovementType.RETURN_IN,
                quantity: returnItem.quantity,
                balanceAfter: updatedInv.stockQty,
                referenceId: order.id,
                note: returnItem.reason
                  ? `Customer exchange/return restock: ${returnItem.reason}`
                  : 'Customer exchange/return restock',
                createdById: userId,
              },
            });
          } else {
            const existingInv = await tx.branchInventory.findUnique({
              where: {
                branchId_variantId: {
                  branchId: dto.branchId,
                  variantId: returnItem.variantId,
                },
              },
              select: { stockQty: true },
            });

            await tx.stockLedger.create({
              data: {
                branchId: dto.branchId,
                variantId: returnItem.variantId,
                type: StockMovementType.DAMAGE,
                quantity: 0,
                balanceAfter: existingInv?.stockQty ?? 0,
                referenceId: order.id,
                note: returnItem.reason
                  ? `Damaged item returned by customer: ${returnItem.reason}`
                  : 'Damaged item returned by customer',
                createdById: userId,
              },
            });
          }

          returnedItemsReceipt.push({
            orderItemId: originalItem.id,
            variantId: originalItem.variantId,
            productName: originalItem.productName,
            variantName: originalItem.variantName,
            sku: originalItem.sku,
            quantity: returnItem.quantity,
            unitPrice,
            lineCredit,
            condition: returnItem.condition,
            reason: returnItem.reason,
          });
        }

        // Step B â€” Deduct Replacement Garments
        const replacementItems = dto.replacementItems ?? [];
        let replacementTotal = 0;
        const replacementItemsReceipt: Array<{
          variantId: string;
          productName: string;
          variantName: string;
          sku: string;
          quantity: number;
          unitPrice: number;
          lineTotal: number;
        }> = [];

        if (replacementItems.length > 0) {
          const replacementVariantIds = [
            ...new Set(replacementItems.map((r) => r.variantId)),
          ];
          const variants = await tx.productVariant.findMany({
            where: { id: { in: replacementVariantIds } },
            include: { product: { select: { name: true, isActive: true } } },
          });
          const variantMap = new Map(variants.map((v) => [v.id, v]));
          const replacementQtyByVariant = new Map<string, number>();

          for (const replacement of replacementItems) {
            const variant = variantMap.get(replacement.variantId);
            if (!variant || !variant.product.isActive) {
              throw new NotFoundException(
                `Active replacement variant "${replacement.variantId}" not found`,
              );
            }

            const activePrice = Number(
              variant.discountPrice ?? variant.sellingPrice,
            );
            const lineTotal = this.roundMoney(
              replacement.quantity * activePrice,
            );
            replacementTotal = this.roundMoney(replacementTotal + lineTotal);

            replacementQtyByVariant.set(
              variant.id,
              (replacementQtyByVariant.get(variant.id) ?? 0) +
                replacement.quantity,
            );

            replacementItemsReceipt.push({
              variantId: variant.id,
              productName: variant.product.name,
              variantName: variant.name,
              sku: variant.sku,
              quantity: replacement.quantity,
              unitPrice: activePrice,
              lineTotal,
            });
          }

          for (const [variantId, qty] of replacementQtyByVariant.entries()) {
            const inv = await tx.branchInventory.findUnique({
              where: {
                branchId_variantId: {
                  branchId: dto.branchId,
                  variantId,
                },
              },
            });
            const availableQty = (inv?.stockQty ?? 0) - (inv?.reservedQty ?? 0);
            if (!inv || availableQty < qty) {
              throw new BadRequestException(
                `Insufficient available stock in branch "${dto.branchId}" for replacement variant "${variantId}" (available: ${availableQty}, requested: ${qty})`,
              );
            }

            const updatedInv = await tx.branchInventory.update({
              where: { id: inv.id },
              data: { stockQty: { decrement: qty } },
            });

            await tx.stockLedger.create({
              data: {
                branchId: dto.branchId,
                variantId,
                type: StockMovementType.EXCHANGE_OUT,
                quantity: -qty,
                balanceAfter: updatedInv.stockQty,
                referenceId: order.id,
                note: 'Exchange replacement issued',
                createdById: userId,
              },
            });
          }
        }

        // Step C â€” Financial Settlement & Customer Due Adjustment
        const netDifference = this.roundMoney(replacementTotal - returnCredit);
        let nextGrandTotal = Number(order.grandTotal);
        let nextPaidAmount = Number(order.paidAmount);
        let nextDueAmount = Number(order.dueAmount);
        let dueAdjusted = 0;
        let refundAmount = 0;

        if (netDifference > 0) {
          nextPaidAmount = this.roundMoney(nextPaidAmount + netDifference);
          nextGrandTotal = this.roundMoney(nextGrandTotal + netDifference);
        } else if (netDifference < 0) {
          const credit = Math.abs(netDifference);
          nextGrandTotal = this.roundMoney(
            Math.max(0, nextGrandTotal - credit),
          );

          if (order.customer && Number(order.customer.dueBalance) > 0) {
            dueAdjusted = this.roundMoney(
              Math.min(Number(order.customer.dueBalance), credit),
            );
            await tx.customer.update({
              where: { id: order.customer.id },
              data: { dueBalance: { decrement: dueAdjusted } },
            });
            nextDueAmount = this.roundMoney(
              Math.max(0, nextDueAmount - dueAdjusted),
            );
            refundAmount = this.roundMoney(credit - dueAdjusted);
          } else {
            refundAmount = credit;
          }
        }

        // Step D â€” Update Order Status & Record Exchange Receipt
        const allItemsReturned = order.items.every(
          (item) =>
            item.returnedQty + (requestedQtyByOrderItem.get(item.id) ?? 0) >=
            item.quantity,
        );
        const hasReplacements = replacementItems.length > 0;
        const nextStatus =
          allItemsReturned && !hasReplacements
            ? OrderStatus.RETURNED
            : OrderStatus.EXCHANGED;
        const exchangeType = hasReplacements
          ? 'EXCHANGE'
          : allItemsReturned
            ? 'FULL_RETURN'
            : 'PARTIAL_RETURN';

        const nextPaymentStatus =
          nextStatus === OrderStatus.RETURNED && refundAmount > 0
            ? PaymentStatus.REFUNDED
            : nextDueAmount > 0
              ? nextPaidAmount > 0
                ? PaymentStatus.PARTIAL
                : PaymentStatus.UNPAID
              : PaymentStatus.PAID;

        const exchangeRecord = await tx.orderExchange.create({
          data: {
            orderId: order.id,
            orderNumber: order.invoiceNo,
            branchId: dto.branchId,
            processedById: userId,
            exchangeType,
            returnedItems:
              returnedItemsReceipt as unknown as Prisma.InputJsonValue,
            replacementItems:
              replacementItemsReceipt as unknown as Prisma.InputJsonValue,
            returnCredit,
            replacementTotal,
            netPayableOrRefund: netDifference,
            dueAdjusted,
            refundAmount,
            paymentMethod: dto.paymentMethod ?? null,
            note: dto.note ?? null,
          },
        });

        await tx.order.update({
          where: { id: order.id },
          data: {
            status: nextStatus,
            hasExchanges: true,
            grandTotal: nextGrandTotal,
            paidAmount: nextPaidAmount,
            dueAmount: nextDueAmount,
            paymentStatus: nextPaymentStatus,
          },
        });

        return {
          exchangeId: exchangeRecord.id,
          orderId: order.id,
          invoiceNo: order.invoiceNo,
          exchangeType,
          orderStatus: nextStatus,
          branch: {
            id: branch.id,
            name: branch.name,
            code: branch.code,
          },
          returnedItems: returnedItemsReceipt,
          replacementItems: replacementItemsReceipt,
          returnCredit,
          replacementTotal,
          netPayableOrRefund: netDifference,
          netPaidAmount: netDifference > 0 ? netDifference : 0,
          dueAdjusted,
          refundAmount,
          paymentMethod: dto.paymentMethod ?? null,
          processedById: userId ?? null,
          note: dto.note ?? null,
          createdAt: exchangeRecord.createdAt,
        };
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    this.storefrontService?.clearCatalogCache();
    return result;
  }
}
