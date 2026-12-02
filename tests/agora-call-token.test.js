import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const caller = '10000000-0000-4000-8000-000000000001';
const recipient = '20000000-0000-4000-8000-000000000002';
const callId = '90000000-0000-4000-8000-000000000001';

async function endpoint({ user = caller, status = 'accepted', visible = true, groupAllowed = true, configured = true } = {}) {
    let handler;
    const grants = [];
    const env = { SUPABASE_URL: 'https://project.test', SUPABASE_ANON_KEY: 'public-test-key',
        ...(configured ? { AGORA_APP_ID: 'public-app-id', AGORA_APP_CERTIFICATE: 'server-only-certificate' } : {}) };
    const db = {
        auth: { getUser: async () => ({ data: { user: { id: user } } }) },
        from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: visible ? {
            id: callId, caller_id: caller, recipient_id: recipient, status, transport: 'agora',
            expires_at: new Date(Date.now() + 90000).toISOString(),
        } : null }) }),
        rpc: async () => ({ data: groupAllowed }),
    };
    const context = vm.createContext({ Response, Request, JSON, Date, Deno: {
        env: { get: name => env[name] }, serve: fn => { handler = fn; },
    } });
    const supabase = new vm.SyntheticModule(['createClient'], function () {
        this.setExport('createClient', () => db);
    }, { context });
    const agora = new vm.SyntheticModule(['default'], function () {
        this.setExport('default', { RtcRole: { PUBLISHER: 1 }, RtcTokenBuilder: {
            buildTokenWithUserAccount(...args) { grants.push(args); return 'test-token'; },
        } });
    }, { context });
    const source = stripTypeScriptTypes(await readFile(new URL('../supabase/functions/agora-call-token/index.ts', import.meta.url), 'utf8'));
    const module = new vm.SourceTextModule(source, { context });
    await module.link(specifier => specifier.includes('supabase') ? supabase : agora);
    await module.evaluate();
    const invoke = (body, authorized = true) => handler(new Request('https://edge.test', { method: 'POST',
        headers: authorized ? { Authorization: 'Bearer test-user-token' } : {}, body: JSON.stringify(body),
    }));
    return { invoke, grants };
}

test('direct Agora token uses the call channel and signed-in identity without returning certificate', async () => {
    const api = await endpoint();
    const result = await api.invoke({ callType: 'direct', callId });
    const body = await result.json();
    assert.equal(result.status, 200);
    assert.equal(body.channel, 'direct_' + callId);
    assert.equal(body.uid, caller);
    assert.equal(body.token, 'test-token');
    assert.ok(!JSON.stringify(body).includes('server-only-certificate'));
    assert.equal(api.grants[0][1], 'server-only-certificate');
    assert.equal(api.grants[0][3], caller);
});

test('ringing recipient, hidden call, and unauthenticated requests cannot get direct tokens', async () => {
    const ringing = await endpoint({ user: recipient, status: 'ringing' });
    assert.equal((await ringing.invoke({ callType: 'direct', callId })).status, 403);
    assert.equal(ringing.grants.length, 0);
    const hidden = await endpoint({ visible: false });
    assert.equal((await hidden.invoke({ callType: 'direct', callId })).status, 403);
    assert.equal((await hidden.invoke({ callType: 'direct', callId }, false)).status, 401);
    assert.equal(hidden.grants.length, 0);
});

test('group token requires membership RPC approval and rejects invalid or unconfigured requests', async () => {
    const allowed = await endpoint();
    assert.equal((await allowed.invoke({ callType: 'group', callId })).status, 200);
    assert.equal(allowed.grants[0][2], 'group_' + callId);
    const denied = await endpoint({ groupAllowed: false });
    assert.equal((await denied.invoke({ callType: 'group', callId })).status, 403);
    assert.equal(denied.grants.length, 0);
    assert.equal((await denied.invoke({ callType: 'group', callId: 'bad-id' })).status, 400);
    const unconfigured = await endpoint({ configured: false });
    assert.equal((await unconfigured.invoke({ callType: 'group', callId })).status, 503);
});
