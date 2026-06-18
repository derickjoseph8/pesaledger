import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';

export interface RadAttr {
  attribute: string;
  op: string;
  value: string;
}

/**
 * Writes the FreeRADIUS `rlm_sql` tables that turn a paid subscriber into a network
 * login, and drives the NAS control plane (RFC 5176) when a live session has to change.
 *
 * Design choice that matters: plan attributes live on the GROUP (radgroupreply), not on
 * the user. A subscriber just carries a password (radcheck) and a group membership
 * (radusergroup). So a plan-wide rate-limit change is one group write, and a per-user
 * plan change is one membership swap + a CoA — never a rewrite of every subscriber.
 *
 * The pure build* methods are the contract (unit-tested with no DB); provision/suspend
 * wrap them in the actual writes.
 */
@Injectable()
export class RadiusService {
  private readonly logger = new Logger(RadiusService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ──────────────── pure builders (the rlm_sql contract) ────────────────

  /** The AUTHORISE check item FreeRADIUS matches a PPPoE login against (PAP/CHAP). */
  buildUserCheck(password: string): RadAttr[] {
    return [{ attribute: 'Cleartext-Password', op: ':=', value: password }];
  }

  /** The reply attributes applied to every member of a plan's group. */
  buildPlanGroupReply(rateLimit: string, opts: { interimInterval?: number; framedPool?: string } = {}): RadAttr[] {
    const rows: RadAttr[] = [
      { attribute: 'Service-Type', op: ':=', value: 'Framed-User' },
      { attribute: 'Framed-Protocol', op: ':=', value: 'PPP' },
      { attribute: 'Mikrotik-Rate-Limit', op: ':=', value: rateLimit }, // e.g. "20M/20M" (rx/tx)
    ];
    if (opts.interimInterval) {
      rows.push({ attribute: 'Acct-Interim-Interval', op: ':=', value: String(opts.interimInterval) });
    }
    if (opts.framedPool) {
      rows.push({ attribute: 'Framed-Pool', op: ':=', value: opts.framedPool });
    }
    return rows;
  }

  /** Wall off a non-paying subscriber without forgetting them — reject at AUTHORISE. */
  buildSuspendCheck(): RadAttr[] {
    return [{ attribute: 'Auth-Type', op: ':=', value: 'Reject' }];
  }

  // ──────────────── writes ────────────────

  /**
   * Idempotent (re)provision of one PPPoE user: replace its password and group membership
   * in a single transaction, so a replayed activation can't leave a half-written login.
   */
  async provisionUser(username: string, password: string, groupname: string): Promise<void> {
    const check = this.buildUserCheck(password);
    await this.prisma.$transaction([
      this.prisma.radCheck.deleteMany({ where: { username } }),
      this.prisma.radUserGroup.deleteMany({ where: { username } }),
      this.prisma.radCheck.createMany({ data: check.map((a) => ({ username, ...a })) }),
      this.prisma.radUserGroup.create({ data: { username, groupname, priority: 1 } }),
    ]);
    this.logger.log(`RADIUS provisioned ${username} → group '${groupname}'`);
  }

  /** Push a plan's attributes onto its RADIUS group (the network half of plan sync). */
  async syncPlanGroup(
    groupname: string,
    rateLimit: string,
    opts: { interimInterval?: number; framedPool?: string } = {},
  ): Promise<void> {
    const reply = this.buildPlanGroupReply(rateLimit, opts);
    await this.prisma.$transaction([
      this.prisma.radGroupReply.deleteMany({ where: { groupname } }),
      this.prisma.radGroupReply.createMany({ data: reply.map((a) => ({ groupname, ...a })) }),
    ]);
    this.logger.log(`RADIUS group '${groupname}' synced → ${rateLimit}`);
  }

  /**
   * Mid-cycle plan change: swap the user's group, then CoA the live session so it picks up
   * the new rate limit without forcing a reconnect.
   */
  async changePlan(username: string, groupname: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.radUserGroup.deleteMany({ where: { username } }),
      this.prisma.radUserGroup.create({ data: { username, groupname, priority: 1 } }),
    ]);
    await this.sendCoA(username);
    this.logger.log(`RADIUS ${username} moved to group '${groupname}' + CoA sent`);
  }

  /** Non-payment enforcement: reject at AUTHORISE and drop any live session. */
  async suspendUser(username: string): Promise<void> {
    const check = this.buildSuspendCheck();
    await this.prisma.$transaction([
      this.prisma.radCheck.deleteMany({ where: { username } }),
      this.prisma.radCheck.createMany({ data: check.map((a) => ({ username, ...a })) }),
    ]);
    await this.disconnect(username);
    this.logger.log(`RADIUS ${username} suspended (Auth-Type:=Reject) + session dropped`);
  }

  // ──────────────── NAS control plane (RFC 5176) ────────────────
  // A confirmed payment / plan change has to reach a session that's ALREADY online, not
  // just the next login. That's a CoA (Change-of-Authorization) or a Disconnect-Message
  // sent to the BNG on udp/3799. Modelled here as the boundary; a real impl shells out to
  // `radclient` or speaks the packet directly.

  private async sendCoA(username: string): Promise<void> {
    this.logger.debug(`RADIUS CoA → re-apply attributes for ${username} (RFC 5176, udp/3799)`);
    // await this.nas.coa(username, attrs);
  }

  private async disconnect(username: string): Promise<void> {
    this.logger.debug(`RADIUS Disconnect-Message (PoD) for ${username} (RFC 5176, udp/3799)`);
    // await this.nas.disconnect(username);
  }
}
