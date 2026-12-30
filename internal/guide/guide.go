// Package guide decodes Bluetooth SIG Glucose Measurement (0x2A18).
package guide

import (
	"encoding/binary"
	"errors"
	"math"
	"time"
)

const Profile = "roche-accu-chek-guide"
const Model = "Accu-Chek Guide"
const ParserVersion = "guide-gls-v1"

type Reading struct {
	Sequence uint16
	Time     time.Time
	MMol     float64
}

// Timing only accepts SIG Meal codes on measurements that announced a
// matching 0x2A34. A missing or unsupported marker never invalidates a reading.
func Timing(flags, mealCode byte) *string {
	if flags&0x10 == 0 {
		return nil
	}
	switch mealCode {
	case 1:
		return new("before_meal")
	case 2:
		return new("after_meal")
	case 3:
		return new("fasting")
	}
	return nil
}

func Parse(raw []byte, loc *time.Location) (Reading, error) {
	var r Reading
	invalid := errors.New("invalid Guide glucose measurement")
	if len(raw) < 13 || raw[0]&0xe2 != 2 {
		return r, invalid
	}
	flags := raw[0]
	i := 10
	if flags&1 != 0 {
		i += 2
	}
	n := i + 3
	if flags&8 != 0 {
		n += 2
	}
	if len(raw) != n {
		return r, invalid
	}
	le := binary.LittleEndian.Uint16
	r.Sequence = le(raw[1:])
	year, month, day := int(le(raw[3:])), time.Month(raw[5]), int(raw[6])
	base := time.Date(year, month, day, int(raw[7]), int(raw[8]), int(raw[9]), 0, loc)
	if year < 2000 || year > 9999 || base.Year() != year || base.Month() != month || base.Day() != day || raw[7] > 23 || raw[8] > 59 || raw[9] > 59 {
		return r, invalid
	}
	r.Time = base
	if i == 12 {
		offset := int16(le(raw[10:]))
		r.Time = base.Add(time.Duration(offset) * time.Minute)
		if r.Time.Year() > 9999 {
			return r, invalid
		}
	}
	// Exclude control solution, missing samples and sensor errors. A clock
	// fault also prevents reliable member attribution.
	sample := raw[i+2] & 15
	if sample == 0 || sample >= 10 || (flags&8 != 0 && le(raw[i+3:])&0x0ffe != 0) {
		return r, invalid
	}
	sf := le(raw[i:])
	mantissa := sf & 0xfff
	if mantissa == 0 || mantissa >= 0x7fe {
		return r, invalid
	}
	v := float64(mantissa) * math.Pow10(int(int16(sf)>>12))
	if flags&4 != 0 {
		v *= 1000
	} else {
		v *= 1000000 / 180.156
	}
	r.MMol = math.Round(v*10) / 10
	if r.MMol < 0.1 || r.MMol > 100 {
		return r, invalid
	}
	return r, nil
}
