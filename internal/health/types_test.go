package health

import (
	"math"
	"testing"
	"time"
)

func TestMetricValidation(t *testing.T) {
	d := 80.0
	for _, tc := range []struct {
		k  string
		v  float64
		s  *float64
		ok bool
	}{{"blood_pressure", 120, &d, true}, {"blood_pressure", 70, &d, false}, {"blood_pressure", 120, nil, false}, {"weight", 70, nil, true}, {"weight", math.NaN(), nil, false}, {"weight", 70, &d, false}, {"custom", 1, nil, false}} {
		if (ValidateMetric(tc.k, tc.v, tc.s) == nil) != tc.ok {
			t.Fatal(tc)
		}
	}
}
func TestBirthPrecision(t *testing.T) {
	now := time.Date(2026, 10, 17, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		date, month string
		ok          bool
	}{{"", "1990-02", true}, {"1990-02-28", "1990-02", true}, {"1990-02-29", "1990-02", false}, {"1990-02-28", "1990-03", false}, {"", "2026-11", false}, {"", "1899-01", false}} {
		if (ValidateBirth(tc.date, tc.month, now) == nil) != tc.ok {
			t.Fatal(tc)
		}
	}
}

func TestGlucoseTiming(t *testing.T) {
	fasting, meal, invalid := "fasting", "dinner", "unknown"
	for _, timing := range []string{"before_meal", "after_meal", "after_1h", "after_2h", "after_3h"} {
		for _, m := range []*string{nil, &meal} {
			if err := ValidateGlucose("blood_glucose", &timing, m); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, tc := range []struct {
		kind         string
		timing, meal *string
		ok           bool
	}{
		{"blood_glucose", nil, nil, true},
		{"blood_glucose", &fasting, nil, true},
		{"blood_glucose", &fasting, &meal, false},
		{"blood_glucose", nil, &meal, false},
		{"blood_glucose", &invalid, nil, false},
		{"blood_glucose", new("before_meal"), &invalid, false},
		{"blood_glucose", new("after_1h"), &invalid, false},
		{"waist", &fasting, nil, false},
		{"weight", nil, &meal, false},
	} {
		if (ValidateGlucose(tc.kind, tc.timing, tc.meal) == nil) != tc.ok {
			t.Fatalf("%+v", tc)
		}
	}
}
