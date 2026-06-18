import { RadiusService } from '../src/provisioning/radius.service';

/**
 * The rlm_sql rows are a contract with FreeRADIUS: wrong attribute name or op and the NAS
 * silently ignores the line. These tests pin the attributes a PPPoE plan actually needs,
 * so the provisioning bridge stays honest about what it writes.
 */
describe('RadiusService (rlm_sql contract)', () => {
  const svc = new RadiusService(null as never); // pure builders need no DB

  it('authenticates a PPPoE user with Cleartext-Password := <secret>', () => {
    expect(svc.buildUserCheck('s3cr3t')).toEqual([{ attribute: 'Cleartext-Password', op: ':=', value: 's3cr3t' }]);
  });

  it('puts the plan rate limit on the group, with PPP framing', () => {
    const reply = svc.buildPlanGroupReply('20M/20M');
    const byAttr = Object.fromEntries(reply.map((r) => [r.attribute, r.value]));
    expect(byAttr['Mikrotik-Rate-Limit']).toBe('20M/20M');
    expect(byAttr['Framed-Protocol']).toBe('PPP');
    expect(byAttr['Service-Type']).toBe('Framed-User');
  });

  it('adds interim accounting and an IP pool only when asked', () => {
    const base = svc.buildPlanGroupReply('20M/20M');
    const withOpts = svc.buildPlanGroupReply('20M/20M', { interimInterval: 300, framedPool: 'pppoe-pool' });
    expect(base.find((r) => r.attribute === 'Acct-Interim-Interval')).toBeUndefined();
    expect(withOpts.find((r) => r.attribute === 'Acct-Interim-Interval')?.value).toBe('300');
    expect(withOpts.find((r) => r.attribute === 'Framed-Pool')?.value).toBe('pppoe-pool');
  });

  it('suspends by rejecting at AUTHORISE without deleting the user', () => {
    expect(svc.buildSuspendCheck()).toEqual([{ attribute: 'Auth-Type', op: ':=', value: 'Reject' }]);
  });
});
