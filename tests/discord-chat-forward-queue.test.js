'use strict';

const assert = require('node:assert/strict');
const { DiscordChatForwardQueue } = require('../discord/chat-forward-queue');
const { MessageFlags } = require('discord.js');
const {
  buildDiscordToGameEmbed, buildServerChatMessage, CHAT_FROM_DISCORD_COLOR, formatChatPlayerName, formatDiscordBridgeMessage,
  formatPlayerChatBody, GREEN_CHAT_SOURCE, matchMentionKeywords
} = require('../discord/chat-message-format');
const {
  buildFloodSummaryMessage,
  createFloodSummaryPublisher,
  formatFloodSummaryDescription,
  normalizeFloodSummaryReasons
} = require('../discord/flood-summary');

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function testDiscordInviteFormatting() {
  const expectedInvite = 'Join: https://discord\\[.\\]gg/4RQJvRngwy';
  const clickableInvite = 'Join: https://discord.gg/4RQJvRngwy';
  assert.equal(
    formatDiscordBridgeMessage('Join: [https://discord.gg/4RQJvRngwy](https://discord.gg/4RQJvRngwy)'),
    expectedInvite
  );
  assert.equal(
    formatDiscordBridgeMessage('Join: [https://discord[.]gg/4RQJvRngwy](https://discord[.]gg/4RQJvRngwy)'),
    expectedInvite,
    'an already neutralized invite label must not break Markdown parsing'
  );
  assert.equal(
    formatDiscordBridgeMessage('Join: [https://discord/[./]gg/4RQJvRngwy](https://discord[.]gg/4RQJvRngwy)'),
    expectedInvite,
    'a server-obfuscated invite label must collapse to the clean destination once'
  );
  assert.equal(
    formatDiscordBridgeMessage(
      'Join: [https://discord.gg/4RQJvRngwy](https://discord.gg/4RQJvRngwy)',
      { allowDiscordInvites: true }
    ),
    clickableInvite,
    'trusted bot invites must remain clickable'
  );
  assert.equal(
    formatDiscordBridgeMessage(
      'Join: [https://discord/[./]gg/4RQJvRngwy](https://discord[.]gg/4RQJvRngwy)',
      { allowDiscordInvites: true }
    ),
    clickableInvite,
    'trusted server-obfuscated invites must be restored after flattening'
  );
  assert.equal(
    formatDiscordBridgeMessage('[Server map](https://map.example.net/)'),
    'Server map (https://map.example.net/)'
  );
}

async function testSerialDelivery() {
  let active = 0;
  let maxActive = 0;
  const delivered = [];
  const sources = [];
  const forwarder = new DiscordChatForwardQueue({
    perUserBurst: 20,
    minSendIntervalMs: 0,
    send: async item => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await wait(5);
      delivered.push(item.message);
      sources.push(item.source);
      active -= 1;
      return true;
    }
  });

  const results = await Promise.all([
    forwarder.enqueue({ username: 'Alice', message: 'one', source: 'mineflayer-message-greenchat' }),
    forwarder.enqueue({ username: 'Bob', message: 'two' }),
    forwarder.enqueue({ username: 'Carol', message: 'three' })
  ]);

  assert.deepEqual(results, [true, true, true]);
  assert.equal(maxActive, 1, 'only one Discord request may be in flight');
  assert.deepEqual(delivered, ['one', 'two', 'three']);
  assert.deepEqual(sources, ['mineflayer-message-greenchat', 'unspecified', 'unspecified']);
}

async function testDistinctMessagesAreNeverTreatedAsFlood() {
  const delivered = [];
  const suppressed = [];
  const forwarder = new DiscordChatForwardQueue({
    // These retired options deliberately reproduce the old low burst limit.
    // Distinct messages must still pass if a deployment has them in its env.
    perUserBurst: 2,
    perUserWindowMs: 1_000,
    summaryDelayMs: 10,
    minSendIntervalMs: 0,
    send: async item => {
      delivered.push(item);
      return true;
    },
    onSuppressed: event => suppressed.push(event)
  });

  const results = await Promise.all([
    forwarder.enqueue({ username: 'Spammer', message: 'one' }),
    forwarder.enqueue({ username: 'Spammer', message: 'two' }),
    forwarder.enqueue({ username: 'Spammer', message: 'three' }),
    forwarder.enqueue({ username: 'Spammer', message: 'four' }),
    forwarder.enqueue({ username: 'Spammer', message: 'five' })
  ]);
  await wait(30);

  assert.deepEqual(results, [true, true, true, true, true]);
  assert.deepEqual(delivered.map(item => item.message), ['one', 'two', 'three', 'four', 'five']);
  assert.deepEqual(suppressed, [], 'flood protection must only suppress copied messages');
}

async function testSameMillisecondDuplicatesAreSuppressed() {
  const delivered = [];
  const suppressed = [];
  const forwarder = new DiscordChatForwardQueue({
    perUserBurst: 8,
    perUserWindowMs: 10_000,
    duplicateWindowMs: 10_000,
    summaryDelayMs: 10,
    minSendIntervalMs: 0,
    send: async item => {
      delivered.push(item);
      return true;
    },
    onSuppressed: event => suppressed.push(event)
  });

  const repeated = 'same flood message';
  const createdAt = Date.now();
  const results = await Promise.all(Array.from({ length: 8 }, () =>
    forwarder.enqueue({ username: 'Spammer', message: repeated, createdAt })
  ));
  await wait(30);

  assert.deepEqual(results, Array(8).fill(true));
  assert.equal(delivered.length, 2, 'only the first duplicate and one summary may reach Discord');
  assert.equal(delivered[0].message, repeated);
  assert.match(delivered[1].message, /Skipped 7 messages/);
  assert.equal(suppressed.length, 7);
  assert.equal(suppressed.every(event => event.reason === 'duplicate-message'), true);
}

async function testDuplicateNormalizationAndExpiry() {
  const delivered = [];
  let currentTime = 10_000;
  const forwarder = new DiscordChatForwardQueue({
    perUserBurst: 20,
    duplicateWindowMs: 1_000,
    summaryDelayMs: 10_000,
    minSendIntervalMs: 0,
    now: () => currentTime,
    send: async item => {
      delivered.push(item.message);
      return true;
    }
  });

  await forwarder.enqueue({ username: 'Alice', message: 'Hello   World' });
  await forwarder.enqueue({ username: 'Alice', message: ' hello\u200B world ' });
  currentTime += 999;
  await forwarder.enqueue({ username: 'Alice', message: 'HELLO WORLD' });
  currentTime += 1_001;
  await forwarder.enqueue({ username: 'Alice', message: 'HELLO WORLD' });

  assert.deepEqual(delivered, ['Hello   World', 'HELLO WORLD']);
}

async function testSystemMessagesBypassFloodButStillDeduplicate() {
  const delivered = [];
  const suppressed = [];
  const forwarder = new DiscordChatForwardQueue({
    perUserBurst: 2,
    perUserWindowMs: 10_000,
    duplicateWindowMs: 10_000,
    summaryDelayMs: 10,
    minSendIntervalMs: 0,
    send: async item => {
      delivered.push(item.message);
      return true;
    },
    onSuppressed: event => suppressed.push(event)
  });

  const serverMessages = [
    'Restarting in 10..',
    'Restarting in 9..',
    'Restarting in 8..',
    'Restarting in 8..',
    'Restarting in 7..',
    'Restarting in 6..'
  ];
  await Promise.all(serverMessages.map(message => forwarder.enqueue({
    username: 'SERVER',
    message,
    bypassFloodProtection: true
  })));
  await wait(30);

  assert.deepEqual(delivered, [
    'Restarting in 10..',
    'Restarting in 9..',
    'Restarting in 8..',
    'Restarting in 7..',
    'Restarting in 6..'
  ], 'every distinct server message must bypass the player burst limit');
  assert.deepEqual(
    suppressed.map(event => [event.reason, event.message]),
    [['duplicate-message', 'Restarting in 8..']],
    'identical server messages must still collapse to the first copy'
  );
  assert.equal(delivered.some(message => /^Skipped /.test(message)), false,
    'a duplicate server message must not create a flood summary');
}

async function testStaleMessagesAreNotSent() {
  const delivered = [];
  let releaseFirst;
  const firstBlocked = new Promise(resolve => { releaseFirst = resolve; });
  const forwarder = new DiscordChatForwardQueue({
    maxAgeMs: 10,
    perUserBurst: 20,
    summaryDelayMs: 10,
    minSendIntervalMs: 0,
    send: async item => {
      delivered.push(item.message);
      if (item.message === 'blocking') await firstBlocked;
      return true;
    }
  });

  const first = forwarder.enqueue({ username: 'Alice', message: 'blocking' });
  const stale = forwarder.enqueue({ username: 'Bob', message: 'old news' });
  await wait(20);
  releaseFirst();
  assert.equal(await first, true);
  assert.equal(await stale, true);
  await wait(30);

  assert.equal(delivered.includes('old news'), false, 'expired queue entries must be discarded');
  assert.equal(delivered.some(message => /Skipped 1 message/.test(message)), true);
}

async function testQueueCapacityIsBounded() {
  let releaseFirst;
  const firstBlocked = new Promise(resolve => { releaseFirst = resolve; });
  const delivered = [];
  const forwarder = new DiscordChatForwardQueue({
    maxQueueSize: 1,
    perUserBurst: 20,
    summaryDelayMs: 10,
    minSendIntervalMs: 0,
    send: async item => {
      delivered.push(item.message);
      if (item.message === 'blocking') await firstBlocked;
      return true;
    }
  });

  const first = forwarder.enqueue({ username: 'Alice', message: 'blocking' });
  const second = forwarder.enqueue({ username: 'Bob', message: 'queued' });
  const overflow = await forwarder.enqueue({ username: 'Carol', message: 'overflow' });
  assert.equal(overflow, true, 'overflow is handled by suppression instead of failing the caller');
  assert.equal(forwarder.pendingCount, 2, 'the active request plus one queued request is the hard bound');

  releaseFirst();
  await Promise.all([first, second]);
  await wait(30);
  assert.equal(delivered.includes('overflow'), false);
}

async function testFloodCannotDisplaceAnotherPlayer() {
  let releaseFirst;
  const firstBlocked = new Promise(resolve => { releaseFirst = resolve; });
  const delivered = [];
  const suppressed = [];
  const forwarder = new DiscordChatForwardQueue({
    maxQueueSize: 3,
    perUserBurst: 20,
    summaryDelayMs: 1_000,
    minSendIntervalMs: 0,
    send: async item => {
      delivered.push(`${item.username}:${item.message}`);
      if (item.message === 'blocking') await firstBlocked;
      return true;
    },
    onSuppressed: event => suppressed.push(event)
  });

  const pending = [
    forwarder.enqueue({ username: 'Spammer', message: 'blocking' }),
    forwarder.enqueue({ username: 'Spammer', message: 'spam two' }),
    forwarder.enqueue({ username: 'Spammer', message: 'spam three' }),
    forwarder.enqueue({ username: 'Spammer', message: 'spam four' })
  ];
  const normalPlayer = forwarder.enqueue({ username: 'Alice', message: 'normal message' });

  assert.equal(forwarder.pendingCount, 4, 'the active request plus the bounded queue must remain the hard limit');
  assert.deepEqual(
    suppressed.map(event => [event.username, event.message, event.reason]),
    [['Spammer', 'spam four', 'queue-fairness']],
    'a repeated spam message must make room for a different player'
  );

  releaseFirst();
  await Promise.all([...pending, normalPlayer]);
  assert.equal(delivered.includes('Alice:normal message'), true, 'an ordinary player must not be suppressed by another user flood');
  assert.equal(delivered.includes('Spammer:spam four'), false);
}

async function testSummaryReasonsAndDuplicateThreshold() {
  const delivered = [];
  const suppressed = [];
  const forwarder = new DiscordChatForwardQueue({
    duplicateWindowMs: 10_000,
    summaryDelayMs: 10,
    minSendIntervalMs: 0,
    send: async item => {
      delivered.push(item);
      return true;
    },
    onSuppressed: event => suppressed.push(event)
  });

  const createdAt = Date.now();
  await Promise.all(Array.from({ length: 3 }, () =>
    forwarder.enqueue({ username: 'Quiet', message: 'oops', createdAt })
  ));
  await wait(30);
  assert.deepEqual(delivered.map(item => item.message), ['oops'],
    'two repeated lines must be dropped without a public summary');
  assert.equal(suppressed.length, 2, 'below-threshold duplicates are still archived');

  delivered.length = 0;
  await Promise.all(Array.from({ length: 4 }, () =>
    forwarder.enqueue({ username: 'Loud', message: 'spam', createdAt })
  ));
  await wait(30);
  assert.equal(delivered.length, 2);
  assert.equal(delivered[1].isSummary, true);
  assert.equal(delivered[1].summaryCount, 3);
  assert.deepEqual(delivered[1].summaryReasons, { duplicate: 3, rate: 0, stale: 0 });
}

async function testFloodSummaryEmbedAndEditInPlace() {
  const reasons = normalizeFloodSummaryReasons({ duplicate: 3, rate: 2 });
  assert.equal(formatFloodSummaryDescription(reasons),
    '**5 messages skipped** — repeated the same message ×3, sent too fast ×2');
  assert.equal(formatFloodSummaryDescription(normalizeFloodSummaryReasons({ stale: 1 })),
    '**1 message skipped** — chat backlog');
  assert.deepEqual(normalizeFloodSummaryReasons(undefined, 4), { duplicate: 0, rate: 4, stale: 0 },
    'legacy totals without reasons count as a rate flood');
  const notice = buildFloodSummaryMessage({ username: '_Spam_', reasons });
  assert.match(notice.content, /^-# 🛡️ \[\\_Spam\\_\]\(<https?:\S+\/player\/_Spam_>\): \*\*5 messages skipped/u);
  assert.equal(notice.embeds, undefined, 'a flood notice is one small line of text');
  assert.deepEqual(notice.allowedMentions, { parse: [] });

  let currentTime = 0;
  const posts = [];
  const channel = {
    id: 'chat',
    send: async options => {
      const message = {
        options,
        deleted: false,
        edit: async next => {
          if (message.deleted) throw new Error('Unknown Message');
          message.options = next;
        }
      };
      posts.push(message);
      return message;
    }
  };
  const publish = createFloodSummaryPublisher({ editWindowMs: 60_000, now: () => currentTime });
  await publish(channel, { username: 'Spammer', summaryReasons: { rate: 2 } });
  currentTime = 30_000;
  await publish(channel, { username: 'spammer', summaryReasons: { duplicate: 3 } });
  assert.equal(posts.length, 1, 'a repeat flood within the window must edit the earlier summary');
  assert.match(posts[0].options.content, /\*\*5 messages skipped\*\*/);

  await publish(channel, { username: 'Other', summaryReasons: { rate: 1 } });
  assert.equal(posts.length, 2, 'each player gets their own summary');

  currentTime = 91_000;
  await publish(channel, { username: 'Spammer', summaryReasons: { rate: 1 } });
  assert.equal(posts.length, 3, 'a flood after the window must post a new summary');

  posts[2].deleted = true;
  currentTime = 92_000;
  await publish(channel, { username: 'Spammer', summaryReasons: { rate: 1 } });
  assert.equal(posts.length, 4, 'a deleted summary must be replaced by a new post');
  assert.match(posts[3].options.content, /\*\*1 message skipped\*\*/);
}

function testDiscordToGameEmbed() {
  const chat = buildDiscordToGameEmbed({
    senderName: 'deireide',
    senderIconUrl: 'https://cdn.example/avatar.png',
    text: 'Resonite check *s-chat*',
    botName: 'WheatMagnate',
    botIconUrl: 'https://cdn.example/bot.png'
  });
  assert.equal(chat.author.name, 'deireide • Discord');
  assert.equal(chat.author.icon_url, 'https://cdn.example/avatar.png');
  assert.equal(chat.description, 'Resonite check \\*s-chat\\*', 'chat text is shown plainly with markdown escaped');
  assert.equal(chat.color, CHAT_FROM_DISCORD_COLOR);
  assert.equal(chat.footer.text, 'Sent to game chat via WheatMagnate');
  assert.equal(chat.footer.icon_url, 'https://cdn.example/bot.png');

  const command = buildDiscordToGameEmbed({ senderName: 'owner', text: '/home `base`', isCommand: true, botName: 'WheatMagnate' });
  assert.equal(command.description, '`/home ˋbaseˋ`', 'commands stay in one code span');
  assert.equal(command.footer.text, 'Command run as WheatMagnate');
  assert.equal(command.author.icon_url, undefined);
}

function testPlayerLineFormatting() {
  const rows = [
    { discord_id: '1', keyword: 'Obsidian' }, { discord_id: '1', keyword: 'discord' },
    { discord_id: '2', keyword: 'bdiev_' }, { discord_id: '3', keyword: 'obs' }
  ];
  assert.deepEqual(matchMentionKeywords('OBSIDIAN for bdiev_', rows), { userIds: ['1', '2'], keywords: ['obsidian', 'bdiev_'] });
  assert.equal(formatPlayerChatBody('OBSIDIAN *for* bdiev_', { keywords: ['obsidian', 'bdiev_'] }),
    '**OBSIDIAN** \\*for\\* **bdiev\\_**', 'keywords are bold as they were typed');
  assert.equal(formatPlayerChatBody('map https://map.net/map', { keywords: ['map'] }), '**map** https://map.net/map',
    'a link must not be broken by the highlight');
  assert.ok(!formatPlayerChatBody('discord.gg/abc', { keywords: ['discord'] }).includes('discord.gg'),
    'the highlight must not bring an invite back to life');

  const green = '```ansi\n\u001b[0;32m> be me\u001b[0m\n```';
  assert.equal(formatPlayerChatBody('be me', { source: GREEN_CHAT_SOURCE }), green, 'the parser has removed the marker');
  assert.equal(formatPlayerChatBody('> be me'), green);
  assert.equal(formatPlayerChatBody('```x', { source: GREEN_CHAT_SOURCE }).match(/`/g).length, 6, 'a line cannot close the block');
  assert.equal(formatPlayerChatBody('see https://a.net', { source: GREEN_CHAT_SOURCE }), 'see https://a.net', 'links stay clickable');

  assert.equal(formatChatPlayerName('Alex'), 'Alex');
  assert.equal(formatChatPlayerName('Alex', { isBot: true, isWhitelisted: true, isNewPlayer: true }), 'Alex 🤖 ⭐ 🌱');

  const notice = buildServerChatMessage('Vote now @everyone\nThanks');
  assert.equal(notice.content, '-# 📢 Vote now @everyone\n-# Thanks');
  assert.deepEqual(notice.allowedMentions, { parse: [] }, 'plain text must not ping');
  assert.equal(notice.flags, MessageFlags.SuppressEmbeds);
  assert.equal(buildServerChatMessage('Server restarts in 5 minutes').content, '📢 **Server restarts in 5 minutes**');
  assert.ok(buildServerChatMessage('_'.repeat(5000)).content.length <= 2000);
}

(async () => {
  testPlayerLineFormatting();
  testDiscordInviteFormatting();
  testDiscordToGameEmbed();
  await testSummaryReasonsAndDuplicateThreshold();
  await testFloodSummaryEmbedAndEditInPlace();
  await testSerialDelivery();
  await testDistinctMessagesAreNeverTreatedAsFlood();
  await testSameMillisecondDuplicatesAreSuppressed();
  await testDuplicateNormalizationAndExpiry();
  await testSystemMessagesBypassFloodButStillDeduplicate();
  await testStaleMessagesAreNotSent();
  await testQueueCapacityIsBounded();
  await testFloodCannotDisplaceAnotherPlayer();
  console.log('Discord chat forward queue tests passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
