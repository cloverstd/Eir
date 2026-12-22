-- The backup control plane is excluded from automatic dumps with
-- --exclude-table-data. Its empty schema and triggers are safe to restore.
CREATE TABLE IF NOT EXISTS backup_keys (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 repository text UNIQUE NOT NULL, recipient text NOT NULL, signing bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS backup_targets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), config jsonb NOT NULL, secret bytea NOT NULL,
 enabled boolean NOT NULL, realtime boolean NOT NULL, next_run timestamptz,
 dirty_since timestamptz, manual boolean NOT NULL DEFAULT false,
 retry_at timestamptz, failures int NOT NULL DEFAULT 0, error text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS backup_jobs (
 target uuid REFERENCES backup_targets ON DELETE CASCADE, id text NOT NULL,
 batch text NOT NULL, reason text NOT NULL, started timestamptz NOT NULL DEFAULT now(),
 finished timestamptz, logical bigint NOT NULL DEFAULT 0, uploaded bigint NOT NULL DEFAULT 0,
 reused bigint NOT NULL DEFAULT 0, pending jsonb, proof_hash text, decrypted timestamptz, verified timestamptz, verify_error boolean NOT NULL DEFAULT false,
 PRIMARY KEY(target,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS backup_one_pending ON backup_jobs(target) WHERE finished IS NULL;
CREATE INDEX IF NOT EXISTS backup_history ON backup_jobs(target,started DESC);
CREATE TABLE IF NOT EXISTS backup_chunks (
 target uuid REFERENCES backup_targets ON DELETE CASCADE, digest text NOT NULL,
 object_id text NOT NULL, bytes bigint NOT NULL, PRIMARY KEY(target,digest)
);
-- One row per committing transaction. Consume visible rows, never assume xid
-- allocation order is commit order. Avoid locking a shared row on ingestion.
CREATE TABLE IF NOT EXISTS backup_changes (
 xid xid8 PRIMARY KEY DEFAULT pg_current_xact_id(), changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION eir_backup_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='collectors' THEN
   IF (NEW.name,NEW.location,NEW.config_version,NEW.binding_id,NEW.lifecycle_state,NEW.protocol_version,NEW.enrollment_nonce)
     IS NOT DISTINCT FROM (OLD.name,OLD.location,OLD.config_version,OLD.binding_id,OLD.lifecycle_state,OLD.protocol_version,OLD.enrollment_nonce) THEN RETURN NULL; END IF;
  ELSIF NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL;
  END IF;
 END IF;
 IF EXISTS(SELECT FROM backup_targets WHERE enabled AND realtime) THEN
  INSERT INTO backup_changes DEFAULT VALUES ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
DO $$
DECLARE tbl text;
BEGIN
 IF NOT EXISTS(SELECT FROM schema_versions WHERE version=8) THEN
  FOREACH tbl IN ARRAY ARRAY['members','devices','bindings','measurements','blood_pressure','body_composition','manual_observations','health_history','medical_documents','firmwares','ai_services'] LOOP
   EXECUTE format('CREATE TRIGGER backup_change AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION eir_backup_changed()',tbl);
  END LOOP;
  CREATE TRIGGER backup_change AFTER INSERT OR DELETE OR UPDATE OF name,location,config_version,binding_id,lifecycle_state,protocol_version,enrollment_nonce ON collectors FOR EACH ROW EXECUTE FUNCTION eir_backup_changed();
  CREATE TRIGGER backup_epoch AFTER UPDATE OF data_epoch ON system_state FOR EACH ROW WHEN (OLD.data_epoch IS DISTINCT FROM NEW.data_epoch) EXECUTE FUNCTION eir_backup_changed();
  INSERT INTO schema_versions(version) VALUES(8);
 END IF;
END $$;
