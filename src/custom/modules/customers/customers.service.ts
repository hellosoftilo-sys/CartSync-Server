import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  CreateCustomerDto,
  PayCustomerDueDto,
  QueryCustomersDto,
  UpdateCustomerDto,
} from './dto/customers.dto.js';

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateCustomerDto) {
    const phone = dto.phone.trim();
    const existing = await this.prisma.customer.findUnique({
      where: { phone },
    });
    if (existing) {
      throw new ConflictException(
        `Customer with phone "${phone}" already exists`,
      );
    }

    return this.prisma.customer.create({
      data: {
        name: dto.name.trim(),
        phone,
        email: dto.email?.trim().toLowerCase(),
        address: dto.address?.trim(),
      },
    });
  }

  async findAll(query: QueryCustomersDto) {
    const { page, limit, search, hasDueOnly } = query;
    const where: Prisma.CustomerWhereInput = {};

    if (hasDueOnly) {
      where.dueBalance = { gt: 0 };
    }
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        include: { _count: { select: { orders: true } } },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.customer.count({ where }),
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
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        orders: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: {
            id: true,
            invoiceNo: true,
            channel: true,
            status: true,
            grandTotal: true,
            paidAmount: true,
            dueAmount: true,
            paymentStatus: true,
            createdAt: true,
          },
        },
      },
    });
    if (!customer) {
      throw new NotFoundException(`Customer "${id}" not found`);
    }
    return customer;
  }

  async findByPhone(phone: string) {
    const normalized = phone.trim();
    const customer = await this.prisma.customer.findUnique({
      where: { phone: normalized },
    });
    if (!customer) {
      throw new NotFoundException(
        `Customer with phone "${normalized}" not found`,
      );
    }
    return customer;
  }

  async update(id: string, dto: UpdateCustomerDto) {
    await this.findOne(id);

    let phone: string | undefined;
    if (dto.phone !== undefined) {
      phone = dto.phone.trim();
      const conflict = await this.prisma.customer.findFirst({
        where: { phone, NOT: { id } },
      });
      if (conflict) {
        throw new ConflictException(
          `Customer with phone "${phone}" already exists`,
        );
      }
    }

    return this.prisma.customer.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        phone,
        email: dto.email === null ? null : dto.email?.trim().toLowerCase(),
        address: dto.address === null ? null : dto.address?.trim(),
      },
    });
  }

  /**
   * Resolve an existing customer by ID or phone inside a transaction,
   * or create a new customer if a phone number is supplied.
   */
  async resolveCustomerInTx(
    tx: Prisma.TransactionClient,
    params: {
      customerId?: string;
      phone?: string;
      name?: string;
      email?: string;
      address?: string;
    },
  ) {
    if (params.customerId) {
      const existing = await tx.customer.findUnique({
        where: { id: params.customerId },
      });
      if (!existing) {
        throw new NotFoundException(
          `Customer "${params.customerId}" not found`,
        );
      }
      return existing;
    }

    if (!params.phone) {
      return null;
    }

    const phone = params.phone.trim();
    const existingByPhone = await tx.customer.findUnique({ where: { phone } });
    if (existingByPhone) {
      return existingByPhone;
    }

    return tx.customer.create({
      data: {
        name: params.name?.trim() || `Customer ${phone}`,
        phone,
        email: params.email?.trim().toLowerCase(),
        address: params.address?.trim(),
      },
    });
  }

  /**
   * Settle customer due balance atomically and apply payment across open due orders (FIFO).
   */
  async payDue(id: string, dto: PayCustomerDueDto) {
    return this.prisma.$transaction(
      async (tx) => {
        const customer = await tx.customer.findUnique({ where: { id } });
        if (!customer) {
          throw new NotFoundException(`Customer "${id}" not found`);
        }

        const currentDue = Number(customer.dueBalance);
        if (currentDue <= 0) {
          throw new BadRequestException(
            'Customer has no outstanding due balance',
          );
        }
        if (dto.amount > currentDue) {
          throw new BadRequestException(
            `Payment amount (${dto.amount}) exceeds outstanding due balance (${currentDue})`,
          );
        }

        const openOrders = await tx.order.findMany({
          where: {
            customerId: id,
            dueAmount: { gt: 0 },
            paymentStatus: {
              in: [PaymentStatus.UNPAID, PaymentStatus.PARTIAL],
            },
          },
          orderBy: { createdAt: 'asc' },
        });

        let remaining = dto.amount;
        const settledOrderIds: string[] = [];

        for (const order of openOrders) {
          if (remaining <= 0) break;
          const orderDue = Number(order.dueAmount);
          const applied = Math.min(remaining, orderDue);
          const nextDue = Number((orderDue - applied).toFixed(2));
          const nextPaid = Number(
            (Number(order.paidAmount) + applied).toFixed(2),
          );

          await tx.order.update({
            where: { id: order.id },
            data: {
              paidAmount: nextPaid,
              dueAmount: nextDue,
              paymentStatus:
                nextDue <= 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL,
            },
          });

          remaining = Number((remaining - applied).toFixed(2));
          settledOrderIds.push(order.id);
        }

        const nextBalance = Number((currentDue - dto.amount).toFixed(2));
        const updatedCustomer = await tx.customer.update({
          where: { id },
          data: { dueBalance: nextBalance },
        });

        return {
          customer: updatedCustomer,
          paidAmount: dto.amount,
          previousDueBalance: currentDue,
          newDueBalance: nextBalance,
          settledOrderIds,
        };
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
  }
}
