'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', 'public', file), 'utf8').replace(/\r\n/g, '\n');
const app = read('app.js');
const html = read('index.html');
const extract = (start, end) => {
  const from = app.indexOf(start);
  const to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `${start} must exist`);
  return app.slice(from, to);
};
const plain = value => JSON.parse(JSON.stringify(value));

function chatContext() {
  const store = new Map();
  const elements = new Map();
  const context = vm.createContext({
    console, Intl, Date, TypeError, setTimeout, clearTimeout, dateTimeFormatters: new Map(),
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    document: { visibilityState: 'visible' },
    window: {},
    $: selector => elements.get(selector) || null,
    $$: () => [],
    escapeHtml: String,
    appendReplyTarget: (message, username) => `${message} ${username}`,
    posts: [],
    state: {
      accountTimezone: 'UTC', activeTab: 'chat', currentUser: { id: 7, username: 'boss' },
      accounts: [{ id: 'a', username: 'WheatBot', statusPayload: { username: 'WheatBot' } }],
      whisperPlayers: [{ username: 'Zed' }, { username: 'alice' }], activeAccountId: 'a',
      chatMessages: [], chatPending: [], chatOwnMessageIds: new Set(), chatMuted: [], chatFilter: 'all', chatSentHistory: [],
      chatHistoryPosition: null, chatCompletion: null, chatInitialized: false, chatInitialScrollDone: true, chatFollowing: true,
      chatUnreadCount: 0, chatUnreadSeen: true, chatFirstUnreadId: null, chatSearchQuery: '', chatContextMessageId: null
    }
  });
  context.elements = elements;
  vm.runInContext([
    extract('function playerProfileMentionPattern()', '// Front view of the skin'),
    extract('function playerProfileDayKey(value)', '\n}\n') + '\n}\n',
    extract('const CHAT_FILTERS', 'function highlightChatText('),
    extract('function chatIsVisible()', 'function clearGameChatReply()')
  ].join('\n'), context);
  context.rerenderChat = () => {};
  return context;
}

const at = minutes => new Date(Date.UTC(2026, 11, 20, 10, minutes)).toISOString();
const chat = (id, username, message, minutes, extra = {}) => ({ id: String(id), type: 'chat', username, message, createdAt: at(minutes), ...extra });
const event = (id, username, kind, minutes) => ({ id: `activity:${id}`, type: 'activity', event: kind, username, createdAt: at(minutes) });

function testRows() {
  const context = chatContext();
  const messages = [
    event(1, 'A', 'join', 0), event(2, 'B', 'leave', 1), event(3, 'C', 'join', 2),
    chat(10, 'Steve', 'hi WheatBot!', 3), event(4, 'D', 'join', 4),
    chat(11, 'Greeter', 'welcome', 5, { isBot: true }), chat(12, 'Steve', '!pt', 6),
    chat(13, 'WheatBot', '[boss] hello', 7), chat(14, 'WheatBot', 'Playtime: 3d', 8),
    { id: '15', type: 'server', username: 'SERVER', message: 'Restart', createdAt: at(9) }, chat(16, 'Loud', 'WheatBots', 10)
  ];
  const rows = () => plain(context.buildChatItems(messages, context.chatViewOptions())).map(item => item.id);
  assert.deepEqual(rows(), ['activity:1', 'activity:2', 'activity:3', '10', 'activity:4', '11', '12', '13', '14', '15', '16'],
    'every join and leave has a line of its own');
  context.state.chatFilter = 'people';
  assert.deepEqual(rows(), ['10', '13', '16'], 'people only: no bots, commands, events or notices, but what site users wrote');
  context.state.chatFilter = 'mentions';
  assert.deepEqual(rows(), ['10'], 'only the whole name of a bot is a mention');
  context.state.chatFilter = 'all';
  context.state.chatMuted = ['steve', 'D'];
  assert.deepEqual(rows(), ['activity:1', 'activity:2', 'activity:3', '11', '13', '14', '15', '16']);
  context.state.chatSearchQuery = 'hi';
  assert.equal(rows().length, 11, 'a search shows muted players too');
  context.state.chatSearchQuery = '';

  context.state.chatMuted = [];
  context.state.chatFirstUnreadId = '13';
  context.state.chatPending = [{ key: 1, status: 'sending', username: 'WheatBot', message: 'x', createdAt: at(11) }];
  assert.deepEqual(rows().slice(-6), ['unread:13', '13', '14', '15', '16', 'pending:1:sending']);

  assert.equal(context.chatContinuationKey([chat(1, 'Steve', 'a', 0), chat(2, 'steve', 'b', 4)], 1), 'steve');
  assert.equal(context.chatContinuationKey([chat(1, 'Steve', 'a', 0), chat(2, 'Steve', 'b', 6)], 1), null, 'later messages show the name and time again');
  assert.equal(context.chatNameColor('Steve'), context.chatNameColor('steve'));
  assert.match(context.chatNameColor('Steve'), /^hsl\(\d+ 65% 72%\)$/);
}

function testRepeatedVisits() {
  const context = chatContext();
  const rows = messages => plain(context.buildChatItems(messages, context.chatViewOptions()))
    .map(item => `${item.username} ${item.visits ? item.message : item.event || item.message}`);
  const flapping = Array.from({ length: 14 }, (_, index) => event(100 + index, 'zombi', index % 2 ? 'join' : 'leave', 5 + index / 2));
  assert.deepEqual(rows([
    event(1, 'P3', 'leave', 1), event(2, 'Hey', 'join', 1), event(3, 'Hey', 'leave', 2), event(4, 'Sr', 'join', 2),
    event(5, 'Itz', 'leave', 3), event(6, 'Itz', 'join', 3), ...flapping, event(7, 'Sr', 'leave', 12), event(8, 'sr', 'join', 12)
  ]), ['P3 leave', 'Hey joined and left', 'Itz reconnected', 'zombi reconnected ×7', 'sr joined the game ×2'],
  'one line for each player, at the latest event');
  assert.deepEqual(rows([event(1, 'A', 'join', 0), chat(5, 'B', 'hi', 1), event(2, 'A', 'leave', 2)]), ['B hi', 'A joined and left'],
    'messages in between do not split it');
  assert.deepEqual(rows([event(1, 'A', 'join', 0), event(2, 'A', 'leave', 30)]), ['A join', 'A leave'], 'a real visit keeps both ends');
}

function testKeptHistory() {
  const context = chatContext();
  vm.runInContext('const CHAT_HISTORY_LIMIT = 500;', context);
  const messages = Array.from({ length: 5000 }, (_, index) => chat(index, 'Steve', index % 2 ? '!pt' : 'hi', 1));
  assert.equal(context.chatHistoryStart(messages), 4500);
  context.state.chatFilter = 'people';
  assert.equal(context.chatHistoryStart(messages), 4000, 'a filter keeps a page of what it shows, not thousands of rows');
  context.state.chatFilter = 'mentions';
  assert.equal(context.chatHistoryStart(messages), 1000);
}

function testActivity() {
  const context = vm.createContext({});
  vm.runInContext(extract('function chatHourAxisLabel(', 'function renderChatActivityFacts('), context);
  assert.deepEqual(['12-24 00:00', '12-24 05:00', '12-24 18:00'].map(label => context.chatHourAxisLabel({ label })), ['12-24', '', '18:00']);
  const hours = Array.from({ length: 48 }, (_, index) => ({ label: `h${index}`, value: index < 24 ? 900 : 10 }));
  hours[30].value = 33;
  hours[47].value = 0;
  assert.deepEqual(plain(context.chatActivityFacts(hours, 'hours')), { peak: 33, peakLabel: 'h30', average: 11 },
    'the last day only, and the hour that still goes on is not in the average');
  assert.equal(context.chatActivityFacts([], 'days'), null);
  assert.match(app, /side\.style\.height = `\$\{panelHeight\}px`/, 'the column beside the chat is as tall as the chat');
}

function testUnread() {
  const context = chatContext();
  const { state } = context;
  const fresh = [chat(20, 'Steve', 'one', 1), event(9, 'A', 'join', 1), chat(21, 'Alex', 'two', 2)];
  const list = { clientHeight: 100, scrollHeight: 100, scrollTop: 0 };
  context.elements.set('#chatList', list);
  context.noteUnreadChatMessages(fresh, '19');
  assert.equal(state.chatUnreadCount, 0, 'read while the reader looks at the bottom');
  state.chatAway = true;
  context.noteUnreadChatMessages(fresh, '19');
  assert.deepEqual([state.chatUnreadCount, state.chatFirstUnreadId], [2, '20']);
  context.noteUnreadChatMessages([chat(22, 'Steve', 'three', 3)], '21');
  assert.deepEqual([state.chatUnreadCount, state.chatFirstUnreadId], [3, '20'], 'the line stays before the first unread message');
  state.chatUnreadSeen = true;
  state.chatMuted = ['Steve'];
  context.noteUnreadChatMessages([chat(23, 'Steve', 'x', 4), chat(24, 'Alex', 'y', 4)], '22');
  assert.deepEqual([state.chatUnreadCount, state.chatFirstUnreadId], [1, '24'], 'muted players are not counted');
}

async function testSending() {
  const context = chatContext();
  const { state } = context;
  const pending = { key: 1, text: 'hello  there', message: '[boss] hello  there', accountId: 'a', afterId: '50' };
  state.chatPending.push(pending);
  context.postJson = async (url, body) => { context.posts.push([url, body]); };
  await context.sendPendingChatMessage(pending);
  assert.equal(pending.status, 'sent');
  assert.deepEqual(plain(context.posts), [['/api/chat/send', { message: 'hello  there', accountId: 'a' }]]);
  context.confirmPendingChatMessages([chat(49, 'WheatBot', '[boss] hello there', 1)]);
  assert.equal(state.chatPending.length, 1, 'an older copy of the same words is not this message');
  context.confirmPendingChatMessages([chat(51, 'WheatBot', '[boss] hello there', 1)]);
  assert.equal(state.chatPending.length, 0);
  assert.equal(state.chatOwnMessageIds.has('51'), true);

  const failing = { key: 2, text: 'x', message: '[boss] x', accountId: 'a', afterId: '51' };
  state.chatPending.push(failing);
  context.postJson = async () => { throw new Error('Too many requests.'); };
  await context.sendPendingChatMessage(failing);
  assert.deepEqual([failing.status, failing.error], ['failed', 'Too many requests.'], 'a failure is shown in the chat');
  context.postJson = async () => { throw new TypeError('Failed to fetch'); };
  await context.sendPendingChatMessage(failing);
  assert.equal(failing.error, 'no connection to the site');
  context.discardPendingChatMessage('2');
  assert.equal(state.chatPending.length, 0);
}

function testInput() {
  const context = chatContext();
  const { state } = context;
  const input = {
    value: '', selectionStart: 0, selectionEnd: 0, classList: { toggle() {} },
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  };
  const counter = { hidden: true, textContent: '', classList: { toggle() {} } };
  context.elements.set('#gameChatInput', input);
  context.elements.set('#gameChatCounter', counter);
  const press = (key, extra = {}) => {
    let prevented = false;
    context.handleGameChatKeydown({ key, currentTarget: input, preventDefault() { prevented = true; }, ...extra });
    return prevented;
  };
  const type = value => { input.value = value; input.setSelectionRange(value.length, value.length); context.endChatCompletion(); };

  state.chatMessages = [chat(1, 'Alex', 'a', 0), chat(2, 'Alfred', 'b', 1)];
  assert.equal(press('Tab'), false, 'an empty input leaves Tab to the page');
  type('hey al');
  assert.equal(press('Tab'), true);
  assert.equal(input.value, 'hey Alfred', 'who wrote last comes first');
  press('Tab');
  press('Tab');
  assert.equal(input.value, 'hey alice');
  press('Tab', { shiftKey: true });
  assert.equal(input.value, 'hey Alex');
  type('ze');
  assert.equal(press('Tab'), true);
  assert.equal(input.value, 'Zed');
  assert.equal(press('Tab'), false, 'a complete name leaves Tab to the page');
  type('nobody');
  assert.equal(press('Tab'), false);

  state.chatSentHistory = ['one', 'two'];
  type('draft');
  assert.equal(press('ArrowUp'), false, 'a half-written message is kept');
  type('');
  press('ArrowUp');
  press('ArrowUp');
  press('ArrowUp');
  assert.equal(input.value, 'one');
  press('ArrowDown');
  assert.equal(input.value, 'two');
  press('ArrowDown');
  assert.equal(input.value, '');

  type('x'.repeat(179));
  context.updateChatCounter();
  assert.equal(counter.hidden, true);
  state.chatReply = { username: 'Steve' };
  context.updateChatCounter();
  assert.deepEqual([counter.hidden, counter.textContent], [false, '185/240'], 'the name added by a reply counts');
}

function testPreferences() {
  const context = chatContext();
  context.renderChatToolbar = () => {};
  context.showChatNotice = () => {};
  context.setChatPlayerMuted('JNICALL', true);
  context.setChatPlayerMuted('jnicall', true);
  assert.deepEqual(plain(context.state.chatMuted), ['jnicall']);
  context.state.chatMuted = [];
  context.loadChatPreferences();
  assert.deepEqual(plain(context.state.chatMuted), ['jnicall'], 'kept for this user');
  context.state.currentUser = { id: 8 };
  context.loadChatPreferences();
  assert.deepEqual(plain(context.state.chatMuted), [], 'and for nobody else');
}

function testWiring() {
  const css = read('styles.css');
  assert.match(css, /:not\(:hover\):not\(:focus-within\):not\(\.reply-active\) \.chat-meta \{\s*visibility: hidden;/, 'row buttons are not drawn until wanted');
  assert.match(app, /badge\.dataset\.count === String\(state\.chatUnreadCount\)\) return;/, 'scrolling must not rewrite the counter');
  for (const id of ['chatToolbar', 'chatLoadOlder', 'chatMutedToggle', 'chatMutedList', 'chatUnreadCount', 'chatNotice', 'chatSuggestions', 'gameChatCounter']) {
    assert.equal(html.split(`id="${id}"`).length, 2, `#${id} must exist once`);
  }
  const loadAll = extract('async function loadAll(', 'async function ensureItemIcons()');
  assert.match(loadAll, /refreshChatFromEvent\(\)/);
  assert.doesNotMatch(loadAll, /\/api\/chat\?limit/, 'a full refresh asks only for what is new in the chat');
  assert.match(app, /resumeChatView\(\)\.finally\(\(\) => loadAll\(\)/, 'back on the page, the chat comes before the other sections');
  assert.doesNotMatch(extract('async function handleGameChatSubmit(', 'function updateNotificationBadge('), /setBanner/, 'sending must report in the chat, not in the console');
}

(async () => {
  testRows();
  testRepeatedVisits();
  testKeptHistory();
  testUnread();
  testActivity();
  await testSending();
  testInput();
  testPreferences();
  testWiring();
  console.log('Chat feed UI tests passed.');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
