import { Router } from "express";
import multer from "multer";
import { supabaseAdmin } from "../supabaseClient.js";
import { requireAuth, requireProfile } from "../middleware/auth.js";
import { asyncHandler, parseId, unwrap } from "../utils/helpers.js";

const router = Router();
const signedIn = [requireAuth, requireProfile];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) return cb(null, true);
    cb(Object.assign(new Error("Only image files are allowed."), { status: 400 }));
  },
});

const AUTHOR = "author:users!author_id ( id, first_name, last_name, profile_picture_url )";
const POST_SELECT = `id, content, dining_hall, image_url, created_at, author_id, ${AUTHOR}, likes:post_likes ( user_id ), comments:post_comments ( count )`;

const toAuthor = (a) => ({ id: a.id, name: `${a.first_name} ${a.last_name}`, profilePicture: a.profile_picture_url });

const toApiPost = (row, viewerId) => ({
  id: row.id,
  content: row.content,
  diningHall: row.dining_hall,
  imageUrl: row.image_url,
  createdAt: row.created_at,
  authorId: row.author_id,
  author: toAuthor(row.author),
  likeCount: row.likes.length,
  likedByMe: row.likes.some((l) => l.user_id === viewerId),
  commentCount: row.comments[0]?.count ?? 0,
});

const toApiComment = (c) => ({ id: c.id, content: c.content, createdAt: c.created_at, author: toAuthor(c.author) });

function needId(value) {
  const id = parseId(value);
  if (!id) throw Object.assign(new Error("Invalid id."), { status: 400 });
  return id;
}

function needText(value, max) {
  const text = String(value ?? "").trim();
  if (!text || text.length > max) {
    throw Object.assign(new Error(`Write 1 to ${max} characters.`), { status: 400 });
  }
  return text;
}

router.get("/", asyncHandler(async (req, res) => {
  let query = supabaseAdmin.from("posts").select(POST_SELECT).order("created_at", { ascending: false }).limit(30);
  if (req.query.authorId) query = query.eq("author_id", needId(req.query.authorId));
  const viewerId = parseId(req.query.viewerId);
  res.json(unwrap(await query).map((row) => toApiPost(row, viewerId)));
}));

router.get("/:id", asyncHandler(async (req, res) => {
  const row = unwrap(await supabaseAdmin.from("posts").select(POST_SELECT).eq("id", needId(req.params.id)).maybeSingle());
  if (!row) return res.status(404).json({ error: "Post not found." });
  res.json(toApiPost(row, parseId(req.query.viewerId)));
}));

router.post("/", signedIn, upload.single("image"), asyncHandler(async (req, res) => {
  const content = needText(req.body?.content, 1000);
  const image = req.file ? `data:${req.file.mimetype};base64,${req.file.buffer.toString("base64")}` : null;
  const row = unwrap(await supabaseAdmin.from("posts")
    .insert({ author_id: req.profile.id, content, dining_hall: req.body.diningHall || null, image_url: image })
    .select(POST_SELECT).single());
  res.status(201).json(toApiPost(row, req.profile.id));
}));

async function removeOwn(table, id, profile) {
  let query = supabaseAdmin.from(table).delete().eq("id", id);
  if (profile.role !== "admin") query = query.eq("author_id", profile.id);
  if (!unwrap(await query.select("id")).length) {
    throw Object.assign(new Error("Not found, or not yours to delete."), { status: 404 });
  }
}

router.delete("/:id", signedIn, asyncHandler(async (req, res) => {
  await removeOwn("posts", needId(req.params.id), req.profile);
  res.status(204).end();
}));

const setLike = (liked) => asyncHandler(async (req, res) => {
  const post_id = needId(req.params.id);
  const user_id = req.profile.id;
  const likes = () => supabaseAdmin.from("post_likes");
  unwrap(liked
    ? await likes().upsert({ post_id, user_id }, { onConflict: "post_id,user_id", ignoreDuplicates: true })
    : await likes().delete().eq("post_id", post_id).eq("user_id", user_id));
  const rows = unwrap(await likes().select("user_id").eq("post_id", post_id));
  res.json({ likeCount: rows.length, likedByMe: liked });
});
router.put("/:id/likes", signedIn, setLike(true));
router.delete("/:id/likes", signedIn, setLike(false));

router.get("/:id/comments", asyncHandler(async (req, res) => {
  const rows = unwrap(await supabaseAdmin.from("post_comments")
    .select(`id, content, created_at, ${AUTHOR}`).eq("post_id", needId(req.params.id)).order("created_at"));
  res.json(rows.map(toApiComment));
}));

router.post("/:id/comments", signedIn, asyncHandler(async (req, res) => {
  const row = unwrap(await supabaseAdmin.from("post_comments")
    .insert({ post_id: needId(req.params.id), author_id: req.profile.id, content: needText(req.body?.content, 500) })
    .select(`id, content, created_at, ${AUTHOR}`).single());
  res.status(201).json(toApiComment(row));
}));

router.delete("/comments/:commentId", signedIn, asyncHandler(async (req, res) => {
  await removeOwn("post_comments", needId(req.params.commentId), req.profile);
  res.status(204).end();
}));

export default router;