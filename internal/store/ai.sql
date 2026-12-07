CREATE TABLE IF NOT EXISTS ai_services (
 role text PRIMARY KEY CHECK (role IN ('text','image')),
 base_url text NOT NULL DEFAULT '',
 api_key text NOT NULL DEFAULT '',
 model text NOT NULL DEFAULT ''
);
INSERT INTO ai_services(role) VALUES ('text'),('image') ON CONFLICT DO NOTHING;
ALTER TABLE ai_services
 ADD COLUMN IF NOT EXISTS extra_prompt text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS reasoning_effort text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS temperature double precision CHECK (temperature BETWEEN 0 AND 2),
 ADD COLUMN IF NOT EXISTS top_p double precision CHECK (top_p BETWEEN 0 AND 1);
