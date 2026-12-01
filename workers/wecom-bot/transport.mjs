import { randomUUID } from 'node:crypto';

const MEDIA_TYPES = new Set(['image', 'file', 'video', 'voice']);
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_LENGTH = 4000;
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 256;

// Only these fields cross the bridge. Temporary download URLs, keys, quotes, raw
// callback frames and corp identifiers stay out of business records and logs.
export function normalizeFrame(frame, botId) {
  const body = frame?.body;
  if (!body || body.aibotid !== botId || !validId(body.msgid) || !validId(body.from?.userid)) return null;
  const isAction = body.msgtype === 'event' && body.event?.eventtype === 'template_card_event';
  const isWelcome = body.msgtype === 'event' && body.event?.eventtype === 'enter_chat';
  const chatType = body.chattype ?? ((isAction || isWelcome) ? (body.chatid ? 'group' : 'single') : undefined);
  if (chatType !== 'single' && chatType !== 'group') return null;
  const chatId = chatType === 'single' ? body.from.userid : body.chatid;
  if (!validId(chatId)) return null;
  const event = {
    event_id: body.msgid, kind: isAction ? 'card_action' : 'message',
    chat_type: chatType, chat_id: chatId, actor_id: body.from.userid, message_type: isWelcome ? 'enter_chat' : body.msgtype,
  };
  if (isWelcome) return chatType === 'single' ? event : null;
  if (isAction) {
    const action = body.event.template_card_event ?? body.event;
    if (!validId(action.event_key)) return null;
    event.action_key = action.event_key;
    if (validId(action.task_id)) event.task_id = action.task_id;
    return event;
  }
  const mediaTypes = new Set();
  let text;
  if (body.msgtype === 'text') {
    text = body.text?.content;
  } else if (MEDIA_TYPES.has(body.msgtype)) {
    mediaTypes.add(body.msgtype);
    if (body.msgtype === 'voice') text = body.voice?.content;
  } else if (body.msgtype === 'mixed' && Array.isArray(body.mixed?.msg_item)) {
    const parts = [];
    for (const item of body.mixed.msg_item) {
      if (item?.msgtype === 'text' && typeof item.text?.content === 'string') parts.push(item.text.content);
      if (MEDIA_TYPES.has(item?.msgtype)) mediaTypes.add(item.msgtype);
    }
    text = parts.join('\n');
  } else {
    return null;
  }
  if (typeof text === 'string' && text.length) event.text = text.slice(0, MAX_TEXT_LENGTH);
  if (mediaTypes.size) event.media_types = [...mediaTypes];
  return event;
}

function newCard(card) {
  if (card.task_id || card.card_type === 'button_interaction') {
    return { ...card, task_id: randomUUID() };
  }
  return card;
}

function definiteRejection(error) {
  // The pinned SDK rejects with the WeCom ACK frame for an explicit nonzero
  // response and rejects with Error on timeout or transport interruption.
  return Number.isInteger(error?.errcode) && error.errcode !== 0;
}

async function checkedAck(promise) {
  const result = await promise;
  if (result?.errcode !== 0) throw result ?? new Error('Missing platform acknowledgement');
}

export async function respond(client, event, requestId, response, elapsedMs) {
  const card = response?.card;
  if (!card) return;
  const sendNewCard = () => checkedAck(client.sendMessage(event.chat_id, {
    msgtype: 'template_card', template_card: newCard(card),
  }));
  if (response.mode === 'send' || !requestId) return sendNewCard();
  const headersOnly = { headers: { req_id: requestId } };
  if (event.message_type === 'enter_chat') {
    if (elapsedMs >= 4500) return sendNewCard();
    return checkedAck(client.replyWelcome(headersOnly, { msgtype: 'template_card', template_card: newCard(card) }));
  }
  if (event.kind === 'card_action') {
    // Allow 500 ms for transport before the platform's 5-second deadline.
    if (response.mode !== 'update' || !event.task_id || elapsedMs >= 4500) return sendNewCard();
    try {
      await checkedAck(client.updateTemplateCard(headersOnly, { ...card, task_id: event.task_id }));
    } catch (error) {
      if (!definiteRejection(error)) throw error;
      return sendNewCard();
    }
  } else {
    await checkedAck(client.replyTemplateCard(headersOnly, newCard(card)));
  }
}

function decodeAttachment(attachment) {
  const { type, filename, content_base64: encoded } = attachment;
  if (!MEDIA_TYPES.has(type) || typeof filename !== 'string' || !filename.trim() || filename.length > 255 ||
      /[\\/\x00-\x1f\x7f]/.test(filename) || typeof encoded !== 'string' ||
      !encoded.length || encoded.length > 4 * Math.ceil(MAX_FILE_BYTES / 3) ||
      encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)) return null;
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.length > MAX_FILE_BYTES || bytes.toString('base64') !== encoded) return null;
  return bytes;
}

export async function deliver(client, delivery) {
  const invalid = { status: 'FAILED', error_code: 'invalid_payload' };
  if (!validId(delivery.chat_id)) return invalid;
  const { card, text, attachment } = delivery;
  if ([card, text, attachment].filter(value => value != null).length !== 1) return invalid;
  try {
    if (attachment) {
      const bytes = decodeAttachment(attachment);
      if (!bytes) return invalid;
      let mediaId;
      try {
        const uploaded = await client.uploadMedia(bytes, { type: attachment.type, filename: attachment.filename });
        mediaId = uploaded.media_id;
        if (!validId(mediaId)) throw new Error('Missing media ID');
      } catch {
        // Upload produces temporary media. A chat send has not yet been attempted.
        return { status: 'FAILED', error_code: 'upload_failed' };
      }
      await checkedAck(client.sendMediaMessage(delivery.chat_id, attachment.type, mediaId));
    } else if (card?.card_type) {
      await checkedAck(client.sendMessage(delivery.chat_id, { msgtype: 'template_card', template_card: newCard(card) }));
    } else if (typeof text === 'string' && text.trim()) {
      await checkedAck(client.sendMessage(delivery.chat_id, { msgtype: 'markdown', markdown: { content: text } }));
    } else {
      return invalid;
    }
    return { status: 'SENT' };
  } catch (error) {
    return definiteRejection(error)
      ? { status: 'FAILED', error_code: 'sdk_rejected' }
      : { status: 'UNKNOWN', error_code: 'delivery_uncertain' };
  }
}
