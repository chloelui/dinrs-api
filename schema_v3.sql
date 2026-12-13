CREATE TABLE IF NOT EXISTS connection_requests (
    id SERIAL PRIMARY KEY,
    sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (sender_id, recipient_id),
    CHECK (sender_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS connection_requests_recipient_idx
  ON connection_requests (recipient_id);
ALTER TABLE connection_requests ENABLE ROW LEVEL SECURITY;

-- existing one-way connections become mutual
INSERT INTO connections (user_id, connected_user_id)
SELECT connected_user_id, user_id FROM connections
ON CONFLICT DO NOTHING;