import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  SalesChannel,
  StockMovementType,
} from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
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
  [OrderStatus.SHIPPED]: [OrderStatus.DELIVERED, OrderStatus.RETURNED],
  [OrderStatus.DELIVERED]: [OrderStatus.RETURNED],
  [OrderStatus.COMPLETED]: [OrderStatus.RETURNED],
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
]);

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly customersService: CustomersService,
  ) {}

  private roundMoney(value: number): number {
    return Number(value.toFixed(2));
  }

  private async generateInvoiceNo(tx: Prisma.TransactionClient): Promise<string> {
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
        item.unitPrice ??
        Number(variant.discountPrice ?? variant.sellingPrice);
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
  async posCheckout(dto: PosCheckoutDto, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const branch = await tx.branch.findUnique({
        where: { id: dto.branchId },
        select: { id: true, isActive: true },
      });
      if (!branch || !branch.isActive) {
        throw new NotFoundException(`Active branch "${dto.branchId}" not found`);
      }

      const customer = await this.customersService.resolveCustomerInTx(tx, {
        customerId: dto.customerId,
        phone: dto.customerPhone,
        name: dto.customerName,
      });

      const { subtotal, preparedItems, aggregatedQty } =
        await this.prepareOrderItems(tx, dto.items);

      const discountAmount = dto.discountAmount ?? 0;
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

      for (const [variantId, quantity] of aggregatedQty.entries()) {
        await this.inventoryService.applyMovementInTx(tx, {
          branchId: dto.branchId,
          variantId,
          type: StockMovementType.POS_SALE,
          quantity,
          referenceId: invoiceNo,
          note: `POS sale ${invoiceNo}`,
          createdById: actorId,
        });
      }

      if (customer && payment.dueAmount > 0) {
        await tx.customer.update({
          where: { id: customer.id },
          data: { dueBalance: { increment: payment.dueAmount } },
        });
      }

      if (customer && payment.paidAmount > 0) {
        const earnedPts = Math.floor(payment.paidAmount / 100);
        if (earnedPts > 0) {
          await tx.customer.update({
            where: { id: customer.id },
            data: { loyaltyPts: { increment: earnedPts } },
          });
        }
      }

      return tx.order.create({
        data: {
          invoiceNo,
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
            | Prisma.InputJsonValue
            | undefined,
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
    });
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
    return this.prisma.$transaction(async (tx) => {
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
            | Prisma.InputJsonValue
            | undefined,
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
    });
  }

  /**
   * Transition an order through its omnichannel lifecycle, synchronizing
   * stock reservations, fulfillment deductions, cancellations, and returns.
   */
  async updateStatus(id: string, dto: UpdateOrderStatusDto, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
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
    });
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
}
