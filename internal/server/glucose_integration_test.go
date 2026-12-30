package server

import (
	"context"
	"testing"
	"time"
)

func TestGlucoseObservationsIntegration(t *testing.T) {
	db, member, other, request := observationFixture(t)
	path := "members/" + member + "/observations"
	query := "health/observations?member_id=" + member + "&kind=blood_glucose"
	input := map[string]any{"kind": "blood_glucose", "value": 7.8, "measured_at": time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)}
	legacy := request("POST", path, input, 200)
	if legacy["glucose_timing"] != nil || legacy["meal"] != nil {
		t.Fatal(legacy)
	}
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	input["glucose_timing"] = "after_2h"
	input["meal"] = "breakfast"
	first := request("POST", path, input, 200)
	input["value"] = 7.2
	second := request("POST", path, input, 200)
	if first["id"] == second["id"] || second["meal"] != "breakfast" {
		t.Fatal(first, second)
	}
	page := request("GET", query, nil, 200)
	if page["total"] != float64(3) {
		t.Fatal(page)
	}
	check := func(items []any) {
		t.Helper()
		found := 0
		for _, item := range items {
			r := item.(map[string]any)
			if r["member_id"] != member {
				continue
			}
			found++
			if r["id"] == legacy["id"] {
				if r["glucose_timing"] != nil || r["value"] != 7.8 {
					t.Fatal(r)
				}
			} else if r["glucose_timing"] != "after_2h" || r["meal"] != "breakfast" || r["unit"] != "mmol/L" {
				t.Fatal(r)
			}
		}
		if found != 3 {
			t.Fatal(found)
		}
	}
	check(page["items"].([]any))
	check(request("GET", "offline/snapshot", nil, 200)["observations"].([]any))
	id := first["id"].(string)
	request("PUT", "members/"+other+"/observations/"+id, input, 404)
	request("DELETE", "members/"+other+"/observations/"+id, nil, 404)
	delete(input, "glucose_timing")
	delete(input, "meal")
	if row := request("PUT", path+"/"+id, input, 200); row["meal"] != "breakfast" || row["glucose_timing"] != "after_2h" {
		t.Fatal(row)
	}
	input["glucose_timing"] = "before_meal"
	input["meal"] = "dinner"
	if row := request("PUT", path+"/"+id, input, 200); row["glucose_timing"] != "before_meal" || row["meal"] != "dinner" {
		t.Fatal(row)
	}
	delete(input, "meal")
	input["glucose_timing"] = "fasting"
	for _, r := range []map[string]any{first, legacy} {
		row := request("PUT", path+"/"+r["id"].(string), input, 200)
		if row["glucose_timing"] != "fasting" || row["meal"] != nil {
			t.Fatal(row)
		}
	}
	input["meal"] = "lunch"
	request("POST", path, input, 400)
	input["kind"] = "weight"
	input["value"] = 70
	request("PUT", path+"/"+id, input, 400)
	delete(input, "glucose_timing")
	delete(input, "meal")
	if row := request("PUT", path+"/"+id, input, 200); row["glucose_timing"] != nil || row["meal"] != nil {
		t.Fatal(row)
	}
	request("DELETE", path+"/"+second["id"].(string), nil, 204)
	if got := request("GET", query, nil, 200)["total"]; got != float64(1) {
		t.Fatal(got)
	}
}
