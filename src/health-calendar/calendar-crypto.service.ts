import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'node:crypto';

@Injectable()
export class CalendarCryptoService {
  private readonly key: Buffer;

  constructor(private readonly config: ConfigService) {
    const raw = this.config.get<string>('CALENDAR_TOKEN_ENCRYPTION_KEY', '').trim();
    if (raw.length >= 32) {
      this.key = crypto.createHash('sha256').update(raw).digest();
    } else {
      this.key = crypto.createHash('sha256').update('dev-calendar-key-change-in-prod').digest();
    }
  }

  encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]).toString('base64url');
  }

  decrypt(encoded: string): string {
    const buf = Buffer.from(encoded, 'base64url');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }

  signOAuthState(payload: string): string {
    const hmac = crypto.createHmac('sha256', this.key).update(payload).digest('base64url');
    return `${payload}.${hmac}`;
  }

  verifyOAuthState(state: string): string | null {
    const dot = state.lastIndexOf('.');
    if (dot < 1) return null;
    const payload = state.slice(0, dot);
    const sig = state.slice(dot + 1);
    const expected = crypto.createHmac('sha256', this.key).update(payload).digest('base64url');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    return payload;
  }
}