CREATE TABLE IF NOT EXISTS ai_services (
 role text PRIMARY KEY CHECK (role IN ('text','image')),
 base_url text NOT NULL DEFAULT '',
 api_key text NOT NULL DEFAULT '',
 model text NOT NULL DEFAULT ''
);
INSERT INTO ai_services(role) VALUES ('text'),('image') ON CONFLICT DO NOTHING;
