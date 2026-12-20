import { Injectable } from '@nestjs/common';
import { LoginLockout } from '../auth';

/** Failed admin sign-ins (M1-30), counted apart from tenant sign-ins: same limits, own keys. */
@Injectable()
export class AdminLoginLockout extends LoginLockout {
  protected override readonly scope = 'a:auth:fail';
}
