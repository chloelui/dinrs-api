import { Router } from "express";
import { supabaseAdmin } from "../supabaseClient.js";
import { asyncHandler, parseId, unwrap } from "../utils/helpers.js";
import { requireAuth, requireProfile } from "../middleware/auth.js";

const router = Router();

router.use("/:meId", requireAuth, requireProfile, (req, res, next) => {
    const id = parseId(req.params.meId);
    if (!id) return res.status(400).json({ error: "Invalid user id." });
    if (id !== req.profile.id) {
        return res.status(403).json({ error: "You can only act as yourself." });
    }
    req.meId = id;
    next();
});

async function isConnected(a, b) {
  const rows = unwrap(await supabaseAdmin.from("connections").select("user_id").eq("user_id", a).eq("connected_user_id", b).limit(1));
  return rows.length > 0;
}

// accepting = mutual connection in both directions
async function makeConnection(a, b) {
  unwrap(await supabaseAdmin.from("connections").upsert(
        [
          { user_id: a, connected_user_id: b },
          { user_id: b, connected_user_id: a },
        ],
        { onConflict: "user_id,connected_user_id", ignoreDuplicates: true }
      )
  );
}

// GET /requests/:meId (requests sent to and from me)
router.get("/:meId", asyncHandler(async (req, res) => {
  const me = req.meId;

  const rows = unwrap(await supabaseAdmin.from("connection_requests").select("id, sender_id, recipient_id, created_at").or(`sender_id.eq.${me},recipient_id.eq.${me}`).order("created_at", { ascending: false }));

  const outgoing = rows.filter((r) => r.sender_id === me).map((r) => ({ requestId: r.id, userId: r.recipient_id }));

  const incomingRows = rows.filter((r) => r.recipient_id === me);
  let senders = [];
  if (incomingRows.length > 0) {
    senders = unwrap(await supabaseAdmin.from("users").select("id, first_name, last_name, major, graduation_year, profile_picture_url").in("id", incomingRows.map((r) => r.sender_id)));
  }
  const senderById = new Map(senders.map((s) => [s.id, s]));

  const incoming = incomingRows.filter((r) => senderById.has(r.sender_id)).map((r) => {
      const s = senderById.get(r.sender_id);
      return {
        requestId: r.id,
        createdAt: r.created_at,
        user: {
          id: s.id,
          name: `${s.first_name} ${s.last_name}`,
          major: s.major,
          graduationYear: String(s.graduation_year),
          profilePicture: s.profile_picture_url,
        },
      };
    });

  res.json({ incoming, outgoing });
}));

// POST /requests/:meId/to/:otherId (send a request)
router.post("/:meId/to/:otherId", asyncHandler(async (req, res) => {
  const me = req.meId;
  const other = parseId(req.params.otherId);
  if (!other || other === me) return res.status(400).json({ error: "Invalid user id." });

  const target = unwrap(await supabaseAdmin.from("users").select("id").eq("id", other).maybeSingle());
  if (!target) return res.status(404).json({ error: "User not found." });

  if (await isConnected(me, other)) return res.json({ status: "connected" });

  // automatically connect if other user has also requested me
  const reverse = unwrap(await supabaseAdmin.from("connection_requests").select("id").eq("sender_id", other).eq("recipient_id", me).maybeSingle());
  if (reverse) {
    await makeConnection(me, other);
    unwrap(await supabaseAdmin.from("connection_requests").delete().eq("id", reverse.id));
    return res.status(201).json({ status: "connected" });
  }

  unwrap(await supabaseAdmin.from("connection_requests").upsert(
        { sender_id: me, recipient_id: other },
        { onConflict: "sender_id,recipient_id", ignoreDuplicates: true }
      )
  );
  res.status(201).json({ status: "pending" });
}));

// DELETE /requests/:meId/to/:otherId (cancel a request)
router.delete("/:meId/to/:otherId", asyncHandler(async (req, res) => {
  const me = req.meId;
  const other = parseId(req.params.otherId);
  if (!other) return res.status(400).json({ error: "Invalid user id." });

  unwrap(await supabaseAdmin.from("connection_requests").delete().eq("sender_id", me).eq("recipient_id", other));
  res.status(204).end();
}));

// POST /requests/:meId/from/:otherId/accept
router.post("/:meId/from/:otherId/accept", asyncHandler(async (req, res) => {
  const me = req.meId;
  const other = parseId(req.params.otherId);
  if (!other) return res.status(400).json({ error: "Invalid user id." });

  const request = unwrap(await supabaseAdmin.from("connection_requests").select("id").eq("sender_id", other).eq("recipient_id", me).maybeSingle());
  if (!request) return res.status(404).json({ error: "No pending request from that user." });

  await makeConnection(me, other);
  unwrap(await supabaseAdmin.from("connection_requests").delete().eq("id", request.id));
  res.json({ status: "connected" });
}));

// POST /requests/:meId/from/:otherId/decline
router.post("/:meId/from/:otherId/decline", asyncHandler(async (req, res) => {
  const me = req.meId;
  const other = parseId(req.params.otherId);
  if (!other) return res.status(400).json({ error: "Invalid user id." });

  unwrap(await supabaseAdmin.from("connection_requests").delete().eq("sender_id", other).eq("recipient_id", me));
  res.status(204).end();
}));

export default router;