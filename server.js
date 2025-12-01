// server.js - simple Express bot (config-driven)
const express = require('express');
const axios = require('axios');
const bodyParser = require('body-parser');
const config = require('./config.json');

const app = express();
app.use(bodyParser.json({ limit: '1mb' }));

// env vars (set these in Vercel or your host)
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || 'verifytoken123';
const PAGE_ACCESS_TOKEN = process.env.PAGE_ACCESS_TOKEN || ''; // set real token
const SHEET_WEBHOOK_URL = process.env.SHEET_WEBHOOK_URL || ''; // google apps script url

const TRIGGERS = (config.triggers || []).map(t => t.toLowerCase());
const MESSAGES = config.messages || {};
const QUICK_REPLIES = config.quickReplies || [];

// webhook verification (GET)
app.get('/webhook', (req, res) => {
const mode = req.query['hub.mode'];
const token = req.query['hub.verify_token'];
const challenge = req.query['hub.challenge'];
if (mode === 'subscribe' && token === VERIFY_TOKEN) {
console.log('WEBHOOK_VERIFIED');
return res.status(200).send(challenge);
}
return res.sendStatus(403);
});

// helper: check follow status (uses IG-scoped id)
async function checkIfUserFollows(igUserId) {
if (!igUserId) return { followsBusiness: false, username: '' };
try {
const url = `https://graph.facebook.com/${igUserId}?fields=is_user_follow_business,is_business_follow_user,username&access_token=${PAGE_ACCESS_TOKEN}`;
const r = await axios.get(url);
const d = r.data || {};
return { followsBusiness: !!d.is_user_follow_business, username: d.username || '' };
} catch (err) {
console.error('checkIfUserFollows error:', err.response ? err.response.data : err.message);
return { followsBusiness: false, username: '' };
}
}

// helper: send plain text message
async function sendTextMessageToUser(igUserId, text) {
if (!igUserId) return;
const endpoint = `https://graph.facebook.com/v17.0/me/messages?access_token=${PAGE_ACCESS_TOKEN}`;
const payload = { messaging_product: 'instagram', recipient: { user_id: igUserId }, message: { text } };
try {
await axios.post(endpoint, payload);
console.log('Sent text to', igUserId);
} catch (err) {
console.error('sendTextMessageToUser error:', err.response ? err.response.data : err.message);
}
}

// helper: send quick reply (Kindly share details)
async function sendQuickReply(igUserId) {
if (!igUserId) return;
const endpoint = `https://graph.facebook.com/v17.0/me/messages?access_token=${PAGE_ACCESS_TOKEN}`;
const quickRepliesFormatted = (QUICK_REPLIES || []).map(q => ({
content_type: 'text',
title: q.title,
payload: q.payload
}));
const payload = {
messaging_product: 'instagram',
recipient: { user_id: igUserId },
message: {
text: MESSAGES.notFollowingAsk || 'Please follow to get details.',
quick_replies: quickRepliesFormatted
}
};
try {
await axios.post(endpoint, payload);
console.log('Sent quick reply to', igUserId);
} catch (err) {
console.error('sendQuickReply error', err.response ? err.response.data : err.message);
}
}

// helper: save to Google Sheet via Apps Script webhook
async function saveLeadToSheet(obj) {
if (!SHEET_WEBHOOK_URL) return;
try {
await axios.post(SHEET_WEBHOOK_URL, obj);
} catch (err) {
console.error('saveLeadToSheet error', err.message);
}
}

// main webhook receiver (POST)
app.post('/webhook', async (req, res) => {
res.sendStatus(200); // quick ack
try {
const body = req.body;
console.log('WEBHOOK BODY', JSON.stringify(body, null, 2));

if (!body.entry) return;

for (const entry of body.entry) {
// 'changes' typically for comments
if (entry.changes) {
for (const change of entry.changes) {
// comments on media
if (change.field && change.field === 'comments') {
const val = change.value || {};
const commentText = (val.text || '').toLowerCase();
const commentId = val.id || val.comment_id || '';
// author info may be in val.from
const author = val.from || {};
// Some webhooks provide app-scoped id under from.id or from.user_id
const authorId = author.id || author.user_id || null;
const username = author.username || author.name || '';

if (!commentText) continue;
// check triggers
if (TRIGGERS.some(t => commentText.includes(t))) {
// check follow status
const followInfo = await checkIfUserFollows(authorId);
if (followInfo.followsBusiness) {
// send details
const msg = (MESSAGES.alreadyFollowing || 'Here are the details:') .replace('{{username}}', followInfo.username || username);
await sendTextMessageToUser(authorId, msg);
await saveLeadToSheet({ username: followInfo.username || username || authorId, comment: commentText, commentId, timestamp: new Date().toISOString(), status: 'sent_immediately' });
} else {
// ask to click quick reply
await sendQuickReply(authorId);
await saveLeadToSheet({ username: username || authorId, comment: commentText, commentId, timestamp: new Date().toISOString(), status: 'asked_to_follow' });
}
}
} // end comments
} // end changes loop
} // end if entry.changes

// handle messaging events (quick_reply clicks or messages)
if (entry.messaging) {
for (const m of entry.messaging) {
const msg = m.message || {};
const fromId = m.sender && m.sender.id;
// quick_reply payload sometimes appears as message.quick_reply.payload or message.reply_to
const payload = (msg.quick_reply && msg.quick_reply.payload) || (msg.postback && msg.postback.payload) || null;
if (!fromId) continue;
if (payload === 'ASK_SHARE') {
const followInfo = await checkIfUserFollows(fromId);
if (followInfo.followsBusiness) {
const msgText = (MESSAGES.afterFollow || 'Thanks for following! Here are details:').replace('{{username}}', followInfo.username || '');
await sendTextMessageToUser(fromId, msgText);
await saveLeadToSheet({ username: followInfo.username || fromId, comment: 'quick_reply', commentId: '', timestamp: new Date().toISOString(), status: 'sent_after_follow' });
} else {
const still = (MESSAGES.stillNotFollowing || 'Please follow and click again.');
await sendTextMessageToUser(fromId, still);
}
} else {
// optional: handle plain text replies from user
// you can extend here later
}
}
}

// Some webhook shapes put messages in entry.changes too
if (entry.changes) {
for (const change of entry.changes) {
if (change.field && change.field === 'messages') {
// inspect change.value for message and handle similarly to above
// (left intentionally simple — log the body and adjust if your webhook sends this shape)
console.log('messages change', JSON.stringify(change, null, 2));
}
}
}
}
} catch (err) {
console.error('Webhook processing error', err.message);
}
});

// start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Server listening on port', PORT));