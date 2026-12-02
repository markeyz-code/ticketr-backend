import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User, UserDocument } from '../schemas/user.schema';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private configService: ConfigService,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: (() => {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret) {
          if (process.env.NODE_ENV === 'production') {
            throw new Error('JWT_SECRET is required in production');
          }
          return 'dev_only_ticketr_jwt_secret_change_me';
        }
        return secret;
      })(),
    });
  }

  async validate(payload: { sub: string; email: string; role: string; tenantId?: string }) {
    const user = await this.userModel.findById(payload.sub);
    if (!user || !user.isActive) {
      throw new UnauthorizedException('User account is inactive or missing');
    }
    return {
      userId: user._id.toString(),
      email: user.email,
      name: user.name,
      role: user.role,
      // Always use the user's current tenant. A JWT issued before an account was
      // moved between tenants must not keep access to the previous tenant.
      tenantId: user.tenantId ? user.tenantId.toString() : undefined,
    };
  }
}
