import { Router } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "../supabaseClient.js";
import { requireAuth, requireProfile } from "../middleware/auth.js";
import { asyncHandler, parseId, unwrap } from "../utils/helpers.js";

const router = Router();
router.use(requireAuth, requireProfile);

const BUCKET = "message-images";
const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    IMAGE_TYPES[file.mimetype] ? cb(null, true) : cb(Object.assign(new Error("Images must be JPG, PNG, GIF or WebP."), { status: 400 })),
});

const fail = (status, message) => Object.assign(new Error(message), { status });

const imageUrl = (path) => path ? supabaseAdmin.storage.from(BUCKET).getPublicUrl(path).data.publicUrl : null;

// translate database names into names used by React code
const toApiMessage = (m) => ({
  id: m.id,
  senderId: m.sender_id,
  content: m.content,
  imageUrl: imageUrl(m.image_path),
  createdAt: m.created_at,
  editedAt: m.edited_at,
});

const PERSON_COLUMNS = "id, first_name, last_name, profile_picture_url";
// shares only public info
const toPerson = (u) => ({
  id: u.id,
  name: `${u.first_name} ${u.last_name}`,
  profilePicture: u.profile_picture_url,
});

const pair = (a, b) => (a < b ? { user_a: a, user_b: b } : { user_a: b, user_b: a });
const readColumn = (conv, me) => (conv.user_a === me ? "user_a_last_read_at" : "user_b_last_read_at");

// validate other student's id and can't message yourself
function needOther(value, me) {
  const id = parseId(value);
  if (!id || id === me) throw fail(400, "Invalid student.");
  return id;
}

async function areConnected(a, b) {
  const rows = unwrap(await supabaseAdmin.from("connections").select("user_id").eq("user_id", a).eq("connected_user_id", b).limit(1));
  return rows.length > 0;
}

async function findConversation(me, other) {
  const { user_a, user_b } = pair(me, other);
  return unwrap(await supabaseAdmin.from("conversations").select("*").eq("user_a", user_a).eq("user_b", user_b).maybeSingle());
}

async function findOrCreateConversation(me, other) {
  const existing = await findConversation(me, other);
  if (existing) return existing;
  unwrap(await supabaseAdmin.from("conversations").upsert(pair(me, other), { onConflict: "user_a,user_b", ignoreDuplicates: true }));
  return findConversation(me, other);
}

async function markRead(conv, me, when = new Date().toISOString()) {
  unwrap(await supabaseAdmin.from("conversations").update({ [readColumn(conv, me)]: when }).eq("id", conv.id));
}

// build left-hand column of convos
async function loadConversations(me) {
  const convs = unwrap(await supabaseAdmin.from("conversations").select("*").or(`user_a.eq.${me},user_b.eq.${me}`));
  if (convs.length === 0) return [];

  const otherIds = convs.map((c) => (c.user_a === me ? c.user_b : c.user_a));
  const people = unwrap(await supabaseAdmin.from("users").select(PERSON_COLUMNS).in("id", otherIds));
  const personById = new Map(people.map((p) => [p.id, p]));

  // newest message of each convo
  const lasts = await Promise.all(
    convs.map(async (c) => {const rows = unwrap(await supabaseAdmin.from("messages").select("*").eq("conversation_id", c.id).order("created_at", { ascending: false }).limit(1));
      return rows[0] ?? null;
    })
  );
  const time = (value) => new Date(value).getTime();

  return convs
    .map((c, i) => {
      const other = personById.get(otherIds[i]);
      const last = lasts[i];
      if (!other || !last) return null; // hide conversations with no messages left
      const myRead = c[readColumn(c, me)];
      const unread = last.sender_id !== me && time(last.created_at) > time(myRead);
      return {
        user: toPerson(other),
        lastMessage: {
          content: last.content,
          hasImage: Boolean(last.image_path),
          fromMe: last.sender_id === me,
          createdAt: last.created_at,
        },
        unread,
        activityAt: Math.max(time(last.created_at), time(myRead)),
      };
    }).filter(Boolean).sort((a, b) => b.activityAt - a.activityAt);
}

// get all convos for left column
router.get("/conversations", asyncHandler(async (req, res) => {
  res.json(await loadConversations(req.profile.id));
}));

router.get("/unread-count", asyncHandler(async (req, res) => {
  const list = await loadConversations(req.profile.id);
  res.json({ count: list.filter((c) => c.unread).length });
}));

// open one chat and its history
router.get("/with/:userId", asyncHandler(async (req, res) => {
  const me = req.profile.id;
  const otherId = needOther(req.params.userId, me);
  const other = unwrap(await supabaseAdmin.from("users").select(PERSON_COLUMNS).eq("id", otherId).maybeSingle());
  if (!other) throw fail(404, "Student not found.");

  const conv = await findConversation(me, otherId);
  let messages = [];
  if (conv) {
    const rows = unwrap(await supabaseAdmin.from("messages").select("*").eq("conversation_id", conv.id).order("created_at", { ascending: false }).limit(100));
    messages = rows.reverse().map(toApiMessage); // oldest first for display
    await markRead(conv, me);                   
  }

  res.json({ user: toPerson(other), canMessage: await areConnected(me, otherId), messages });
}));

// sending messages
router.post("/with/:userId", upload.single("image"), asyncHandler(async (req, res) => {
  const me = req.profile.id;
  const otherId = needOther(req.params.userId, me);
  const content = String(req.body?.content ?? "").trim();
  if (content.length > 2000) throw fail(400, "Messages can be up to 2000 characters.");
  if (!content && !req.file) throw fail(400, "Write a message or attach an image.");
  if (!(await areConnected(me, otherId))) {
    throw fail(403, "You can only message students you're connected with.");
  }

  const conv = await findOrCreateConversation(me, otherId);

  let image_path = null;
  if (req.file) {
    image_path = `${conv.id}/${randomUUID()}.${IMAGE_TYPES[req.file.mimetype]}`;
    const { error } = await supabaseAdmin.storage.from(BUCKET).upload(image_path, req.file.buffer, { contentType: req.file.mimetype });
    if (error) throw error;
  }

  const now = new Date().toISOString();
  const row = unwrap(await supabaseAdmin.from("messages").insert({ conversation_id: conv.id, sender_id: me, content, image_path, created_at: now }).select().single());
  await markRead(conv, me, now); // own message counts as read

  res.status(201).json(toApiMessage(row));
}));

// editing/deleting own messages
async function ownMessage(req) {
  const id = parseId(req.params.messageId);
  if (!id) throw fail(400, "Invalid message id.");
  const row = unwrap(await supabaseAdmin.from("messages").select("*").eq("id", id).maybeSingle());
  if (!row || row.sender_id !== req.profile.id) throw fail(404, "Message not found.");
  return row;
}

router.patch("/:messageId", asyncHandler(async (req, res) => {
  const msg = await ownMessage(req);
  const content = String(req.body?.content ?? "").trim();
  if (content.length > 2000) throw fail(400, "Messages can be up to 2000 characters.");
  if (!content && !msg.image_path) throw fail(400, "A message needs text or an image.");
  if (content === msg.content) return res.json(toApiMessage(msg)); // nothing changed

  const row = unwrap(await supabaseAdmin.from("messages").update({ content, edited_at: new Date().toISOString() }).eq("id", msg.id).select().single());
  res.json(toApiMessage(row));
}));

router.delete("/:messageId", asyncHandler(async (req, res) => {
  const msg = await ownMessage(req);
  unwrap(await supabaseAdmin.from("messages").delete().eq("id", msg.id));
  if (msg.image_path) {
    const { error } = await supabaseAdmin.storage.from(BUCKET).remove([msg.image_path]);
    if (error) console.error("Couldn't remove image file:", error);
  }
  res.status(204).end();
}));

export default router;