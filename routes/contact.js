import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { supabaseAdmin } from "../supabaseClient.js";
import { requireAuth, requireProfile } from "../middleware/auth.js";
import { asyncHandler, unwrap } from "../utils/helpers.js";

const router = Router();

// limit to 5 messages/15 mins per visitor
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });

router.post("/", limiter, requireAuth, requireProfile, asyncHandler(async (req, res) => {
  const clean = (key) => String(req.body?.[key] ?? "").trim();
  const firstName = clean("firstName");
  const lastName = clean("lastName");
  const message = clean("message");

  // email comes from verified login token
  const accountEmail = req.authUser.email.toLowerCase();

  if (!firstName || !lastName || !message) {
    return res.status(400).json({ error: "Please fill in every field with valid information." });
  }
  if (message.split(/\s+/).length > 500 || message.length > 5000) {
    return res.status(400).json({ error: "Your message must be 500 words or fewer." });
  }

  unwrap(await supabaseAdmin.from("contact_messages").insert({
    user_id: req.profile.id,
    account_email: accountEmail,
    first_name: firstName,
    last_name: lastName,
    email: accountEmail,
    message,
  }));
  res.status(201).json({ message: "Message sent." });
}));

export default router;