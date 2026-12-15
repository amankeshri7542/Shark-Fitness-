/** Channel names. A socket may only subscribe to channels its token allows. */
export const channels = {
  branch: (branchId: string) => `branch:${branchId}`,
  member: (memberId: string) => `member:${memberId}`,
  session: (sessionId: string) => `session:${sessionId}`,
  tenant: (tenantId: string) => `tenant:${tenantId}`,
} as const;
