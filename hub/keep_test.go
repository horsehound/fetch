package main

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

type keepInfo struct {
	TTLHours        float64 `json:"ttl_hours"`
	TTLDefaultHours float64 `json:"ttl_default_hours"`
	TTLMaxHours     float64 `json:"ttl_max_hours"`
	TTLCustom       bool    `json:"ttl_custom"`
}

func (h *hub) setKeep(token string, hours any, want int) keepInfo {
	h.t.Helper()
	resp := h.as(token, "PUT", "/api/settings", "application/json", jsonBody(map[string]any{"ttl_hours": hours}))
	body := wantStatus(h.t, resp, want)
	var info keepInfo
	json.Unmarshal([]byte(body), &info)
	return info
}

// age makes every item in a store look older than it is.
func age(st *Store, by time.Duration) {
	st.mu.Lock()
	defer st.mu.Unlock()
	for i := range st.items {
		st.items[i].Created -= by.Milliseconds()
	}
}

func TestTheHostCanChooseHowLongThingsStay(t *testing.T) {
	h := newHub(t) // the hub's default is one hour
	h.send(Meta{Kind: "text", Text: "old"}, nil)
	age(h.s.owner.store, 3*time.Hour)

	// Keep forever: even old items survive the janitor.
	if info := h.setKeep(ownerToken, 0, http.StatusOK); info.TTLHours != 0 || !info.TTLCustom || info.TTLDefaultHours != 1 || info.TTLMaxHours != 0 {
		t.Fatalf("after keep forever: %+v", info)
	}
	h.s.tidy()
	if n := len(h.list()); n != 1 {
		t.Fatalf("keep forever: %d items, want 1", n)
	}

	// Longer than the hub's default is fine for the host.
	if info := h.setKeep(ownerToken, 24*30, http.StatusOK); info.TTLHours != 720 {
		t.Fatalf("30 days: %+v", info)
	}

	// Shorter takes effect at once, without waiting for the janitor.
	h.setKeep(ownerToken, 2, http.StatusOK)
	if n := len(h.list()); n != 0 {
		t.Fatalf("after shortening: %d items, want 0", n)
	}

	// The choice survives a restart.
	h.setKeep(ownerToken, 48, http.StatusOK)
	st, err := OpenStore(h.s.owner.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	if d, ok := st.Keep(); !ok || d != 48*time.Hour {
		t.Fatalf("after reopening: %s %v", d, ok)
	}

	// null goes back to the hub's default.
	if info := h.setKeep(ownerToken, nil, http.StatusOK); info.TTLHours != 1 || info.TTLCustom {
		t.Fatalf("back to default: %+v", info)
	}
}

func TestPinnedItemsStayWhateverTheSetting(t *testing.T) {
	h := newHub(t)
	it := h.send(Meta{Kind: "text", Text: "keep me"}, nil)
	h.req("PUT", "/api/items/"+it.ID+"/pin?on=1", "", nil)
	age(h.s.owner.store, 24*time.Hour)
	h.setKeep(ownerToken, 1.0/60, http.StatusOK)
	h.s.tidy()
	if n := len(h.list()); n != 1 {
		t.Fatalf("%d items, want the pinned one", n)
	}
}

func TestGuestsCantKeepThingsLongerThanTheHubAllows(t *testing.T) {
	h := newHub(t) // one hour
	guest := h.join(h.invite(0))
	h.setKeep(guest, 0, http.StatusForbidden)
	h.setKeep(guest, 2, http.StatusForbidden)
	if info := h.setKeep(guest, 0.5, http.StatusOK); info.TTLHours != 0.5 || info.TTLMaxHours != 1 {
		t.Fatalf("half an hour: %+v", info)
	}
	// The guest's choice doesn't touch the host's feed.
	var own keepInfo
	json.NewDecoder(h.req("GET", "/api/info", "", nil).Body).Decode(&own)
	if own.TTLHours != 1 || own.TTLCustom {
		t.Fatalf("host after guest's change: %+v", own)
	}
}

func TestNonsenseKeepTimesAreRefused(t *testing.T) {
	h := newHub(t)
	for _, v := range []any{-1, 0.001, "soon", 1e9} {
		h.setKeep(ownerToken, v, http.StatusBadRequest)
	}
}
