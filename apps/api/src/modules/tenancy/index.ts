// Public entry of the tenancy module (workspaces, members, invitations, roles).
export { TenancyModule } from './tenancy.module';
export { CurrentWorkspace, type WorkspaceContext } from './tenant.guard';
export { MembershipService } from './membership.service';
