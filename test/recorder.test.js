import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Collection } from 'discord.js';
import { VoiceConnectionStatus } from '@discordjs/voice';

const sandbox = mkdtempSync(join(tmpdir(), 'pia-recorder-test-'));
process.env.PIA_DATA = sandbox;
after(() => rmSync(sandbox, { recursive: true, force: true }));
const { validateRules } = await import('../src/state.js');
const { DiscordRecorder, Recording, hasRecordingDestination, memberHasRole, memberMatchesTrigger, positionForFrame } =
  await import('../src/recorder.js');

const rule = { guildId: '111111111111111111', channelId: '222222222222222222',
  noticeChannelId: '333333333333333333', minPeople: 2 };
const userId = '444444444444444444';
const roleId = '555555555555555555';

test('manual recording ends immediately when the last human leaves', () => {
  const recording = Object.assign(Object.create(Recording.prototype), {
    meta: { requester: userId },
    channel: { members: new Collection([['bot', { user: { bot: true } }]]) },
    finish(reason) { this.reason = reason; },
  });
  recording.checkAttendance();
  assert.match(recording.reason, /sem participantes/);
});

test('automatic recording waits while only bots remain and resets the wait when people return', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const humans = [['one', { user: { bot: false } }], ['two', { user: { bot: false } }]];
  const members = new Collection([['bot', { user: { bot: true } }]]);
  const recording = Object.assign(Object.create(Recording.prototype), {
    channel: { members },
    rule: { emptySeconds: 5 },
    syncMembers: () => false,
    finish(reason) { this.reason = reason; },
  });
  recording.checkAttendance();
  t.mock.timers.tick(4999);
  for (const [id, member] of humans) members.set(id, member);
  recording.checkAttendance();
  t.mock.timers.tick(1);
  assert.equal(recording.reason, undefined);
  for (const [id] of humans) members.delete(id);
  recording.checkAttendance();
  t.mock.timers.tick(4999);
  assert.equal(recording.reason, undefined);
  t.mock.timers.tick(1);
  assert.match(recording.reason, /sem participantes/);
});

test('two minutes with one human must be continuous, regardless of other bots', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const member = { user: { bot: false } };
  const members = new Collection([['one', member], ['bot', { user: { bot: true } }]]);
  const recording = Object.assign(Object.create(Recording.prototype), {
    channel: { members },
    syncMembers: () => false,
    finish(reason) { this.reason = reason; },
  });
  recording.checkAttendance();
  t.mock.timers.tick(90000);
  members.set('two', member);
  recording.checkAttendance();
  t.mock.timers.tick(30000);
  assert.equal(recording.reason, undefined);

  members.delete('two');
  recording.checkAttendance();
  t.mock.timers.tick(119999);
  recording.checkAttendance();
  assert.equal(recording.reason, undefined);
  t.mock.timers.tick(1);
  assert.match(recording.reason, /dois minutos/);
});

test('tracks place later speakers and longer pauses on the session clock', () => {
  assert.equal(positionForFrame(0, 1020, 960), 48000);
  assert.equal(positionForFrame(48960, 1048, 960), 48960);
  assert.equal(positionForFrame(49920, 2020, 960), 96000);
});

test('voice rules require explicit channel IDs, bounded timing and unique channels', () => {
  assert.deepEqual(validateRules([rule]), [{
    ...rule, triggerUsers: [], triggerRoles: [], emptySeconds: 30, createdBy: null,
  }]);
  assert.throws(() => validateRules([rule, rule]));
  assert.throws(() => validateRules([{ ...rule, minPeople: 0 }]));
  assert.throws(() => validateRules([{ ...rule, noticeChannelId: '' }]));
  assert.deepEqual(validateRules([{ ...rule, triggerUsers: [userId, userId],
    triggerRoles: [roleId, roleId], emptySeconds: 1800, createdBy: userId }]), [{
    ...rule, triggerUsers: [userId], triggerRoles: [roleId], emptySeconds: 1800, createdBy: userId,
  }]);
  for (const invalid of [
    { triggerRoles: [roleId, 'invalid'] }, { triggerRoles: Array(100).fill(roleId) },
    { triggerUsers: Array(100).fill(userId) }, { emptySeconds: 4 }, { createdBy: Number(userId) },
  ]) assert.throws(() => validateRules([{ ...rule, ...invalid }]), /Regra inválida/);
});

test('Drive readiness uses the assigned bot folder and allows a secondary Google account', (t) => {
  const legacy = { id: '1', folder_id: 'legacy-folder', drive_refresh: 'legacy-refresh', recording_drive_account: 'legacy-google' };
  const bot = { ...legacy, drive_refresh: null, bot_recording_folder_id: 'bot-folder',
    bot_recording_drive_account: 'bot-google', drive_ready: true };
  assert.equal(hasRecordingDestination(bot), true);
  assert.equal(hasRecordingDestination({ ...bot, bot_recording_folder_id: null }), false);
  assert.equal(hasRecordingDestination({ ...bot, drive_refresh: 'legacy-refresh', drive_ready: false }), false);
  assert.equal(hasRecordingDestination(legacy), true);
  assert.equal(hasRecordingDestination({ pro: true, server_processing: true }), true);

  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const channel = { guild: { name: 'Servidor' }, name: 'Sala', members: new Collection() };
  const connection = { receiver: { speaking: new EventEmitter() } };
  const runtime = { account: { id: '1' }, slot: 'dark', panels: { update() {} } };
  for (const [account, folderId, driveAccount] of [
    [bot, 'bot-folder', 'bot-google'],
    [legacy, 'legacy-folder', 'legacy-google'],
    [{ ...legacy, bot_recording_folder_id: null, bot_recording_drive_account: null }, null, null],
  ]) {
    const session = new Recording(account, connection, rule, channel, undefined, {}, runtime);
    const metadata = JSON.parse(readFileSync(join(session.folder, 'recording.json'), 'utf8'));
    assert.deepEqual({ folderId: metadata.folderId, driveAccount: metadata.driveAccount, botSlot: metadata.botSlot },
      { folderId, driveAccount, botSlot: 'dark' });
  }
});

test('changing only the per-bot Drive destination causes re-evaluation', () => {
  const account = { id: '1', rules: [rule], bot_recording_folder_id: 'before',
    bot_recording_drive_account: 'initial-google', drive_ready: false };
  const destinations = (value) => new Map([[rule.guildId, value]]);
  const recorder = Object.assign(Object.create(DiscordRecorder.prototype), {
    destinations: destinations(account),
    evaluations: 0,
    evaluate() { this.evaluations++; },
  });
  recorder.setDestinations(destinations({ ...account }));
  for (const updated of [
    { ...account, bot_recording_folder_id: 'after' },
    { ...account, bot_recording_folder_id: 'after', bot_recording_drive_account: 'new-google' },
    { ...account, bot_recording_folder_id: 'after', bot_recording_drive_account: 'new-google', drive_ready: true },
  ]) recorder.setDestinations(destinations(updated));
  assert.equal(recorder.evaluations, 3);
});

test('auto recording needs the human minimum and either trigger type, regardless of entry order', async () => {
  const roleMember = { id: 'role-member', user: { bot: false }, roles: { cache: new Collection([[roleId, {}]]) } };
  const triggerUser = { id: userId, user: { bot: false } };
  const listener = { id: 'listener', user: { bot: false } };
  const bot = { id: userId, user: { bot: true }, roles: [roleId] };
  const configured = { ...rule, triggerUsers: [userId], triggerRoles: [roleId] };
  assert.equal(memberHasRole(roleMember, roleId), true);
  assert.equal(memberHasRole(bot, roleId), false);
  assert.equal(memberMatchesTrigger(bot, configured), false);
  assert.equal(memberMatchesTrigger(triggerUser, configured), true);

  for (const [first, second] of [[roleMember, listener], [listener, triggerUser]]) {
    const members = new Collection([['bot', bot], [first.id, first]]);
    const channel = { id: rule.channelId, guildId: rule.guildId, members, isVoiceBased: () => true };
    const account = { id: '1', rules: [configured], pro: true, server_processing: true };
    const started = [];
    const recorder = Object.assign(Object.create(DiscordRecorder.prototype), {
      client: { isReady: () => true, channels: { cache: new Map([[channel.id, channel]]) } },
      sessions: new Map(), pending: new Set(), blocked: new Set(),
      destinations: new Map([[rule.guildId, account]]),
      async start(...args) { started.push(args); },
    });
    recorder.evaluate();
    assert.equal(started.length, 0);
    members.set('another', { user: { bot: false } });
    if (first === listener) {
      recorder.evaluate();
      assert.equal(started.length, 0);
    }
    members.delete('another');
    members.set(second.id, second);
    recorder.evaluate();
    assert.deepEqual(started, [[account, configured, channel]]);
    await Promise.resolve();
    recorder.blocked.add(channel.id);
    members.delete(first.id);
    members.delete(second.id);
    recorder.evaluate();
    assert.equal(recorder.blocked.has(channel.id), false);
  }
});

test('two bots can record different rooms in one guild and reserve each room only once', async () => {
  const bot = () => {
    const recorder = Object.create(DiscordRecorder.prototype);
    recorder.startRecording = async () => {
      const connection = new EventEmitter();
      connection.state = { status: VoiceConnectionStatus.Ready };
      return { connection };
    };
    return recorder;
  };
  const pia = bot();
  const dark = bot();
  const roomA = { id: 'room-a', guildId: 'guild' };
  const roomB = { id: 'room-b', guildId: 'guild' };
  const user = { id: 'player' };
  const first = pia.start({}, {}, roomA, user);
  await assert.rejects(dark.start({}, {}, roomA, user), /nesta sala/);
  const [sessionA, sessionB] = await Promise.all([first, dark.start({}, {}, roomB, user)]);
  sessionA.connection.emit(VoiceConnectionStatus.Destroyed);
  sessionB.connection.emit(VoiceConnectionStatus.Destroyed);
  const reused = await dark.start({}, {}, roomA, user);
  assert.ok(reused);
  reused.connection.emit(VoiceConnectionStatus.Destroyed);
});

test('a rule edited after evaluation is checked again before the recording notice', async (t) => {
  const { pool } = await import('../src/db.js');
  const updated = { ...rule, triggerRoles: [roleId] };
  t.mock.method(pool, 'query', async () => ({ rows: [{
    id: 'owner', pro: true, server_processing: true, rules: [updated],
  }] }));
  const recorder = Object.assign(Object.create(DiscordRecorder.prototype), {
    account: { id: 'owner' }, slot: 'primary',
    client: { channels: { fetch: () => assert.fail('A nova regra exige um cargo ausente') } },
  });
  const members = new Collection([['one', { user: { bot: false } }], ['two', { user: { bot: false } }]]);
  const session = await recorder.startRecording(recorder.account, rule, { members });
  assert.equal(session, undefined);
});

test('two bots can record different rooms in one guild and reserve each room only once', async () => {
  const bot = () => {
    const recorder = Object.create(DiscordRecorder.prototype);
    recorder.startRecording = async () => {
      const connection = new EventEmitter();
      connection.state = { status: VoiceConnectionStatus.Ready };
      return { connection };
    };
    return recorder;
  };
  const pia = bot();
  const dark = bot();
  const roomA = { id: 'room-a', guildId: 'guild' };
  const roomB = { id: 'room-b', guildId: 'guild' };
  const user = { id: 'player' };
  const first = pia.start({}, {}, roomA, user);
  await assert.rejects(dark.start({}, {}, roomA, user), /nesta sala/);
  const [sessionA, sessionB] = await Promise.all([first, dark.start({}, {}, roomB, user)]);
  sessionA.connection.emit(VoiceConnectionStatus.Destroyed);
  sessionB.connection.emit(VoiceConnectionStatus.Destroyed);
  const reused = await dark.start({}, {}, roomA, user);
  assert.ok(reused);
  reused.connection.emit(VoiceConnectionStatus.Destroyed);
});
