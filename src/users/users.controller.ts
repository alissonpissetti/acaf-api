import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ConnectCheckoutService } from '../asaas/connect-checkout.service';
import {
  listConnectSavedPaymentMethodsForPlatformUser,
  reconcileConnectMemberForPlatformUser,
} from '../partner/connectMember';
import { updateStore } from '../partner/store';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { User, UserRole } from './user.entity';
import { UsersService } from './users.service';

type AuthRequest = Request & { user: { userId: string } };

@ApiTags('Admin · API')
@ApiBearerAuth('admin-jwt')
@Controller('admin/users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly connectCheckout: ConnectCheckoutService,
  ) {}

  @Get()
  list() {
    return this.users.findAll();
  }

  @Get(':id/access-context')
  accessContext(@Param('id') id: string) {
    return this.users.getAccessContext(id);
  }

  @Get(':id/connect-billing-statement')
  async connectBillingStatement(@Param('id') id: string) {
    const entries = await this.connectCheckout.listBillingStatementForPlatformUser(id);
    return { entries };
  }

  @Get(':id/saved-payment-methods')
  async savedPaymentMethods(@Param('id') id: string) {
    const user = await this.users.findById(id);
    if (!user) {
      throw new BadRequestException('Usuário não encontrado.');
    }
    updateStore((s) => {
      reconcileConnectMemberForPlatformUser(s, {
        id: user.id,
        name: user.name,
        email: user.email,
        cpf: user.cpf,
      });
    });
    const methods = listConnectSavedPaymentMethodsForPlatformUser(id);
    return {
      holderName: methods[0]?.movlyHolderName ?? user.name,
      methods,
    };
  }

  @Post()
  create(
    @Body()
    body: {
      name: string;
      email: string;
      password: string;
      cpf?: string;
      mobilePhone?: string;
      roles?: UserRole[];
    },
  ) {
    return this.users.create(body);
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      cpf?: string;
      mobilePhone?: string;
      active?: boolean;
      password?: string;
      userGroupId?: string | null;
      jobPositionId?: string | null;
      associationId?: string | null;
    },
  ) {
    return this.users.update(id, body);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.users.remove(id, req.user.userId);
  }

  @Post('bulk-delete')
  removeMany(@Body() body: { ids?: string[] }, @Req() req: AuthRequest) {
    if (!Array.isArray(body.ids) || !body.ids.length) {
      throw new BadRequestException('Informe ao menos um usuário.');
    }
    return this.users.removeMany(body.ids, req.user.userId);
  }
}
