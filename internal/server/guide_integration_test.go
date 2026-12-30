package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"eir/internal/guide"
	"eir/internal/store"
)

func TestGuideBackfillIntegration(t *testing.T) {
	db, member, other, request := observationFixture(t)
	ctx := context.Background()
	c, binding := ID(), ID()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.DB.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO collectors(id,protocol_version,binding_id,last_seen,status) VALUES($1,2,$2,now(),'{"online":true,"capabilities":{"profiles":["roche-accu-chek-guide"]}}')`, c, binding)
	created := request("POST", "devices", map[string]any{"profile": guide.Profile, "name": "Synthetic Guide", "collector_id": c, "import_history": true, "address": "02:42:00:00:" + c[:2] + ":" + c[2:4]}, 200)
	d := created["id"].(string)
	t.Cleanup(func() {
		for _, q := range []string{"DELETE FROM operations WHERE collector_id=$1", "DELETE FROM rejected_messages WHERE collector_id=$1", "DELETE FROM receipts WHERE collector_id=$1", "DELETE FROM measurement_audit WHERE measurement_id IN (SELECT id FROM measurements WHERE collector_id=$1)", "DELETE FROM measurements WHERE collector_id=$1", "DELETE FROM bindings WHERE device_id IN(SELECT id FROM devices WHERE collector_id=$1)", "DELETE FROM devices WHERE collector_id=$1", "DELETE FROM collectors WHERE id=$1"} {
			exec(q, c)
		}
	})
	var history bool
	if err := db.DB.QueryRow(ctx, "SELECT (payload->>'import_history')::boolean FROM operation_targets WHERE collector_id=$1", c).Scan(&history); err != nil || !history {
		t.Fatal(err)
	}
	sys, err := db.System(ctx)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
	in := store.Envelope{Version: 2, Profile: guide.Profile, DeviceID: d, CollectorID: c, UserSlot: 1, InstanceID: sys.InstanceID, DataEpoch: sys.DataEpoch, BindingID: binding, MessageID: ID()}
	raw := []byte{6, 42, 0, byte(now.Year()), byte(now.Year() >> 8), byte(now.Month()), byte(now.Day()), byte(now.Hour()), byte(now.Minute()), byte(now.Second()), 56, 0xc0, 17}
	send := func(status string) store.Ack {
		t.Helper()
		in.RawHex = hex.EncodeToString(raw)
		p, _ := json.Marshal(in)
		a, e := db.Ingest(ctx, c, p)
		if e != nil || a.Status != status {
			t.Fatal(a, e)
		}
		return a
	}

	if send("rejected").ErrorCode != "device_inactive" {
		t.Fatal("inactive")
	}
	lifecycle := func(kind, status string, data any) {
		t.Helper()
		p, _ := json.Marshal(map[string]any{"type": kind, "command_id": created["operation_id"], "status": status, "binding_id": binding, "data_epoch": sys.DataEpoch, "instance_id": sys.InstanceID, "data": data})
		ack, err := db.HandleLifecycleEvent(ctx, c, p)
		if err != nil || (kind == "baseline_chunk" && ack["status"] != "stored") {
			t.Fatal(ack, err)
		}
	}
	lifecycle("baseline_chunk", "running", map[string]any{"device_id": d, "chunk_index": 0, "total_chunks": 1, "records": []any{}})
	lifecycle("device_bind", "prepared", nil)
	lifecycle("device_bind", "succeeded", nil)
	if err := db.DB.QueryRow(ctx, "SELECT import_history FROM devices WHERE id=$1", d).Scan(&history); err != nil || history {
		t.Fatal("history option must be consumed", err)
	}
	a := send("stored")
	send("stored")
	in.MessageID = ID()
	raw[0] |= 16
	in.GlucoseMealCode = 1 // replay must not add a marker to the existing reading
	if b := send("stored"); *a.MeasurementID != *b.MeasurementID {
		t.Fatal("replay")
	}
	request("POST", "bindings", map[string]any{"device_id": d, "member_id": member, "user_slot": 1}, 200)
	request("POST", "bindings", map[string]any{"device_id": d, "member_id": other, "user_slot": 1}, 200)
	raw[1]++
	in.MessageID = ID()
	b := send("stored")
	raw[1]++
	in.MessageID = ID()
	exec("INSERT INTO device_baselines VALUES($1,1,$2)", d, fmt.Sprintf("%x", sha256.Sum256(raw[1:10])))
	if send("rejected").ErrorCode != "baseline_record" {
		t.Fatal("baseline")
	}
	in.DataEpoch = ID()
	if send("rejected").ErrorCode != "stale_generation" {
		t.Fatal("stale")
	}
	query := "health/observations?kind=blood_glucose&member_id="
	page := request("GET", query+member, nil, 200)
	snapshot := request("GET", "offline/snapshot", nil, 200)
	found := 0
	for _, o := range snapshot["observations"].([]any) {
		v := o.(map[string]any)
		if v["member_id"] == member && v["source"] == "device" && v["kind"] == "blood_glucose" {
			found++
		}
	}
	if found != 2 {
		t.Fatal("offline count", found)
	}
	if page["total"] != float64(2) || request("GET", query+other, nil, 200)["total"] != float64(0) {
		t.Fatal(page)
	}
	for _, item := range page["items"].([]any) {
		row := item.(map[string]any)
		var timing any
		if row["source_record_id"] == *b.MeasurementID {
			timing = "before_meal"
		}
		if row["source"] != "device" || row["value"] != 5.6 || row["glucose_timing"] != timing || row["meal"] != nil {
			t.Fatal(row)
		}
	}

	id := *a.MeasurementID
	path := "members/" + member + "/device-glucose/" + id
	foreign := "members/" + other + "/device-glucose/" + id
	at := now.Add(24 * time.Hour).Format(time.RFC3339)
	input := map[string]any{"kind": "blood_glucose", "value": 6.25, "measured_at": at, "notes": "synthetic correction"}
	request("PUT", foreign, input, 404)
	request("DELETE", foreign, nil, 404)
	input["kind"] = "weight"
	request("PUT", path, input, 400)
	input["kind"] = "blood_glucose"
	input["glucose_timing"], input["meal"] = "fasting", "lunch"
	request("PUT", path, input, 400)
	input["glucose_timing"] = "before_meal"
	check := func(row map[string]any) {
		t.Helper()
		stamp, err := time.Parse(time.RFC3339, row["measured_at"].(string))
		if err != nil || stamp.UTC().Format(time.RFC3339) != at || row["source_record_id"] != id || row["source"] != "device" ||
			row["value"] != 6.25 || row["glucose_timing"] != "before_meal" || row["meal"] != "lunch" || row["notes"] != input["notes"] {
			t.Fatal(row)
		}
	}
	check(request("PUT", path, input, 200))
	if err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	// Replay the same meter sequence under a new message ID.
	in.DataEpoch, in.MessageID, raw[1] = sys.DataEpoch, ID(), 42
	in.GlucoseMealCode = 3 // must not overwrite a correction
	if replay := send("stored"); *replay.MeasurementID != id {
		t.Fatal(replay)
	}
	check(request("GET", query+member+"&source=device", nil, 200)["items"].([]any)[0].(map[string]any))
	found = 0
	for _, item := range request("GET", "offline/snapshot", nil, 200)["observations"].([]any) {
		row := item.(map[string]any)
		if row["source_record_id"] == id {
			check(row)
			found++
		}
	}
	if found != 1 {
		t.Fatalf("expected one corrected reading in snapshot, got %d", found)
	}
	input["glucose_timing"], input["meal"] = nil, nil
	if row := request("PUT", path, input, 200); row["glucose_timing"] != nil || row["meal"] != nil {
		t.Fatal(row)
	}
	in.MessageID = ID()
	send("stored")
	if row := request("GET", query+member, nil, 200)["items"].([]any)[0].(map[string]any); row["glucose_timing"] != nil {
		t.Fatal("replay restored a cleared marker", row)
	}
	request("DELETE", path, nil, 204)
	request("PUT", path, input, 404)
	request("DELETE", path, nil, 404)
	in.MessageID = ID()
	if replay := send("stored"); *replay.MeasurementID != id {
		t.Fatal(replay)
	}
	if page := request("GET", query+member, nil, 200); page["total"] != float64(1) || page["items"].([]any)[0].(map[string]any)["source_record_id"] == id {
		t.Fatal(page)
	}
	stats := request("GET", "health/statistics?kind=blood_glucose&member_id="+member, nil, 200)
	if stats["total"] != float64(1) || stats["items"].([]any)[0].(map[string]any)["mean"] != 5.6 {
		t.Fatal(stats)
	}
	snapshot = request("GET", "offline/snapshot", nil, 200)
	for _, key := range []string{"measurements", "observations"} {
		for _, item := range snapshot[key].([]any) {
			row := item.(map[string]any)
			if row["source_record_id"] == id || row["id"] == id {
				t.Fatalf("deleted reading in %s", key)
			}
		}
	}
	var intact bool
	if err := db.DB.QueryRow(ctx, `SELECT glucose_mmol=5.6 AND measured_at<>glucose_corrected_at
		AND glucose_deleted_at IS NOT NULL AND (SELECT count(*) FROM measurement_audit
		WHERE measurement_id=$1 AND current->>'glucose_corrected_value' IS NOT NULL)=3
		FROM measurements WHERE id=$1`, id).Scan(&intact); err != nil || !intact {
		t.Fatal("original data or audit missing", err)
	}

	// Unlike an edit, a new meter reading takes the exact timing sent by
	// the device. Postprandial alone gives no information about elapsed hours.
	for code, want := range map[uint8]string{2: "after_meal", 3: "fasting"} {
		raw[1], in.MessageID, in.GlucoseMealCode = 50+code, ID(), code
		m := send("stored")
		var timing string
		if err := db.DB.QueryRow(ctx, "SELECT glucose_timing FROM measurements WHERE id=$1", *m.MeasurementID).Scan(&timing); err != nil || timing != want {
			t.Fatal(code, timing, err)
		}
	}
}
