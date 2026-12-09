// Package broker implements the host-owned credential-release boundary.
package broker

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Version 3 added native-filled. Version 4 added ask-jev and the field mappings.
// Version 5 carries the active tab URL for the explorer site hint.
// Version 6 reports every detection group with blockers, context, scores and visibility.
// Version 7 adds native-state, pin in native-status, hasTotp in native-matches
// and the no-totp code for one-time code fills. Version 8 removes native-diag.
// Version 9 adds native-release-identifier and native-identifier: the
// username-only public-value path with no approval.
const Version = "passsman/9"
const MaxMessageBytes = 64_000

type DocumentIdentity struct {
	DocumentID      *string `json:"documentId"`
	RegisteredNonce string  `json:"registeredNonce"`
	NavigationEpoch int64   `json:"navigationEpoch"`
	TopOrigin       string  `json:"topOrigin"`
	FrameOrigin     string  `json:"frameOrigin"`
	PrivateContext  bool    `json:"privateContext"`
}
type BrowserContext struct {
	DocumentIdentity
	TabID   int64 `json:"tabId"`
	FrameID int64 `json:"frameId"`
}
type OperationIdentity struct {
	OperationID string `json:"operationId"`
	PlanDigest  string `json:"planDigest"`
}
type Assignment struct {
	Handle string `json:"handle"`
	Role   string `json:"role"`
	Source string `json:"source"`
}
type FillPlan struct {
	OperationIdentity
	GroupHandle string           `json:"groupHandle"`
	Revision    int64            `json:"revision"`
	Document    DocumentIdentity `json:"document"`
	Operation   string           `json:"operation"`
	Assignments []Assignment     `json:"assignments"`
	Overwrite   string           `json:"overwrite"`
	Submit      bool             `json:"submit"`
}
type Binding struct {
	BrowserContext
	GroupHandle string `json:"groupHandle"`
	Revision    int64  `json:"revision"`
}
type FillGrant struct {
	OperationIdentity
	Binding   Binding `json:"binding"`
	ItemID    string  `json:"itemId"`
	ExpiresAt int64   `json:"expiresAt"`
	State     string  `json:"state"`
}
type Request struct {
	Version   string             `json:"version"`
	Type      string             `json:"type"`
	RequestID string             `json:"requestId"`
	Context   *BrowserContext    `json:"context,omitempty"`
	Operation *OperationIdentity `json:"operation,omitempty"`
	Plan      *FillPlan          `json:"plan,omitempty"`
	GrantID   string             `json:"grantId,omitempty"`
	Flow      *FlowCommand       `json:"flow,omitempty"`
	ItemID    string             `json:"itemId,omitempty"`
	// FrameURL is the recipient frame URL without the fragment. It is used for
	// one lookup only: never logged, never stored.
	FrameURL string `json:"frameUrl,omitempty"`
	// Status and CompletedHandles are the fill result. Only native-filled has them.
	Status           string   `json:"status,omitempty"`
	CompletedHandles []string `json:"completedHandles,omitempty"`
	// Form is the Ask Jev payload. Only native-ask-jev has it. It has no value.
	Form *JevForm `json:"form,omitempty"`
	// JevRoles is true when the fill uses field roles that Jev chose. Only
	// native-approve has it. Dux shows it to the user.
	JevRoles bool `json:"jevRoles,omitempty"`
	// Origin and After select a page of field mappings. Only native-mappings-list has them.
	Origin string `json:"origin,omitempty"`
	After  string `json:"after,omitempty"`
	// Mapping is one field mapping to store. MappingID names one to delete.
	Mapping   *MappingDefinition `json:"mapping,omitempty"`
	MappingID string             `json:"mappingId,omitempty"`
}

// MatchItem is the only item metadata a native-match reply discloses.
type MatchItem struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	HasTotp bool   `json:"hasTotp"`
}

// MaxMatchItems bounds one native-match reply.
const MaxMatchItems = 64

var fixtureItemID = regexp.MustCompile(`^fixture-account(-2)?$`)

func validItemID(s string, fixture bool) bool {
	return rbwID.MatchString(s) || (fixture && fixtureItemID.MatchString(s))
}

type LockState struct {
	Version   string `json:"version"`
	Type      string `json:"type"`
	Locked    bool   `json:"locked"`
	ExpiresAt *int64 `json:"expiresAt"`
}
type Response struct {
	Version   string            `json:"version"`
	Type      string            `json:"type"`
	RequestID string            `json:"requestId"`
	GrantID   string            `json:"grantId,omitempty"`
	Code      string            `json:"code,omitempty"`
	Grant     *FillGrant        `json:"grant,omitempty"`
	Values    map[string]string `json:"values,omitempty"`
	Lock      *LockState        `json:"lock,omitempty"`
	Flow      *FlowReply        `json:"flow,omitempty"`
	// Jev is the accepted answer of native-jev.
	Jev *JevWire `json:"jev,omitempty"`
	// Items is sent only for native-matches (as [] when empty).
	Items []MatchItem `json:"-"`
	// Count is sent only for native-count (also when 0).
	Count int `json:"-"`
	// Pin is sent with native-status: needed or given.
	Pin string `json:"pin,omitempty"`
	// Value is sent only with native-identifier: the username of a matching
	// item for an identifier-only fill. It is a public value, never a secret.
	Value string `json:"value,omitempty"`
	// Mappings and Next are sent only for native-mappings. Next is null at the end.
	Mappings []MappingDefinition `json:"-"`
	Next     string              `json:"-"`
}

// MarshalJSON adds "items" only for native-matches, even when it is empty,
// and "count" only for native-count, even when it is 0.
func (r Response) MarshalJSON() ([]byte, error) {
	type plain Response
	switch r.Type {
	case "native-matches":
		items := r.Items
		if items == nil {
			items = []MatchItem{}
		}
		return json.Marshal(struct {
			plain
			Items []MatchItem `json:"items"`
		}{plain(r), items})
	case "native-count":
		return json.Marshal(struct {
			plain
			Count int `json:"count"`
		}{plain(r), r.Count})
	case "native-mappings":
		items := r.Mappings
		if items == nil {
			items = []MappingDefinition{}
		}
		var next *string
		if r.Next != "" {
			next = &r.Next
		}
		return json.Marshal(struct {
			plain
			Items []MappingDefinition `json:"items"`
			Next  *string             `json:"next"`
		}{plain(r), items, next})
	}
	return json.Marshal(plain(r))
}

var errInvalid = errors.New("invalid-request")

func validText(s string, max int) bool {
	return s != "" && len(s) <= max && utf8.ValidString(s) && !strings.ContainsAny(s, "\x00\r\n")
}

// The browser must send an already canonical HTTP(S) origin. Paths, userinfo,
// opaque origins, Unicode host spellings and alternate default-port spellings
// are rejected, never interpreted as broader credential scope.
func ValidOrigin(s string) bool {
	u, err := url.Parse(s)
	if err != nil || !validText(s, 512) || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" {
		return false
	}
	if s != u.Scheme+"://"+u.Host || u.Host != strings.ToLower(u.Host) {
		return false
	}
	for _, c := range u.Host {
		if c > 127 || c <= 32 {
			return false
		}
	}
	if (u.Scheme == "https" && u.Port() == "443") || (u.Scheme == "http" && u.Port() == "80") {
		return false
	}
	return u.Hostname() != ""
}

func validDocument(d DocumentIdentity) bool {
	return (d.DocumentID == nil || validText(*d.DocumentID, 512)) && validText(d.RegisteredNonce, 512) && d.NavigationEpoch >= 0 && ValidOrigin(d.TopOrigin) && ValidOrigin(d.FrameOrigin)
}
func sameDocument(a, b DocumentIdentity) bool {
	if (a.DocumentID == nil) != (b.DocumentID == nil) {
		return false
	}
	return (a.DocumentID == nil || *a.DocumentID == *b.DocumentID) && a.RegisteredNonce == b.RegisteredNonce && a.NavigationEpoch == b.NavigationEpoch && a.TopOrigin == b.TopOrigin && a.FrameOrigin == b.FrameOrigin && a.PrivateContext == b.PrivateContext
}
func sameContext(a, b BrowserContext) bool {
	return a.TabID == b.TabID && a.FrameID == b.FrameID && sameDocument(a.DocumentIdentity, b.DocumentIdentity)
}

func validateRequest(r Request, fixtureIDs bool) error {
	if r.Version != Version || !validText(r.RequestID, 512) {
		return errInvalid
	}
	if r.Type == "native-flow" {
		if r.Context != nil || r.Operation != nil || r.Plan != nil || r.GrantID != "" || r.ItemID != "" || r.FrameURL != "" || r.Flow == nil {
			return errInvalid
		}
		return validateFlowCommand(*r.Flow)
	}
	if r.Flow != nil {
		return errInvalid
	}
	if r.ItemID != "" && r.Type != "native-approve" && r.Type != "native-release-identifier" {
		return errInvalid
	}
	if (r.Status != "" || r.CompletedHandles != nil) && r.Type != "native-filled" {
		return errInvalid
	}
	if (r.Form != nil && r.Type != "native-ask-jev") || (r.JevRoles && r.Type != "native-approve") || ((r.Origin != "" || r.After != "") && r.Type != "native-mappings-list") || (r.Mapping != nil && r.Type != "native-mapping-put") || (r.MappingID != "" && r.Type != "native-mapping-delete") {
		return errInvalid
	}
	// The four lookup and fill requests carry the frame URL. No other request may.
	switch r.Type {
	case "native-match", "native-count", "native-approve", "native-release", "native-release-identifier":
		if r.Context == nil {
			return errInvalid
		}
		if _, ok := parseFrameURL(r.FrameURL, r.Context.FrameOrigin); !ok {
			return errInvalid
		}
	default:
		if r.FrameURL != "" {
			return errInvalid
		}
	}
	switch r.Type {
	case "native-associate", "native-lock", "native-unlock", "native-status":
		if r.Context != nil || r.Operation != nil || r.Plan != nil || r.GrantID != "" {
			return errInvalid
		}
	case "native-match", "native-count":
		if r.Context == nil || !validDocument(r.Context.DocumentIdentity) || r.Context.TabID < 0 || r.Context.FrameID < 0 || r.Operation != nil || r.Plan != nil || r.GrantID != "" {
			return errInvalid
		}
	case "native-approve", "native-release":
		if r.Context == nil || !validDocument(r.Context.DocumentIdentity) || r.Context.TabID < 0 || r.Context.FrameID < 0 {
			return errInvalid
		}
		if r.Type == "native-approve" {
			if !validItemID(r.ItemID, fixtureIDs) || r.Operation != nil || r.GrantID != "" || r.Plan == nil || !validText(r.Plan.OperationID, 512) || !validText(r.Plan.PlanDigest, 128) || !sameDocument(r.Plan.Document, r.Context.DocumentIdentity) || validatePlan(*r.Plan) != nil {
				return errInvalid
			}
		} else if r.Plan != nil || r.Operation == nil || !validText(r.GrantID, 512) || !validText(r.Operation.OperationID, 512) || !validText(r.Operation.PlanDigest, 128) {
			return errInvalid
		}
	case "native-release-identifier":
		if r.Context == nil || !validDocument(r.Context.DocumentIdentity) || r.Context.TabID < 0 || r.Context.FrameID < 0 || r.Plan != nil || r.Operation != nil || r.GrantID != "" || !validItemID(r.ItemID, fixtureIDs) {
			return errInvalid
		}
	case "native-ask-jev":
		if r.Context == nil || !validDocument(r.Context.DocumentIdentity) || r.Context.TabID < 0 || r.Context.FrameID < 0 || r.Form == nil || !r.Form.Valid() || r.Operation != nil || r.Plan != nil || r.GrantID != "" {
			return errInvalid
		}
	case "native-mappings-list":
		if r.Context != nil || r.Operation != nil || r.Plan != nil || r.GrantID != "" || (r.Origin != "" && !ValidOrigin(r.Origin)) || (r.After != "" && !noControl(r.After, 96)) {
			return errInvalid
		}
	case "native-mapping-put":
		if r.Context != nil || r.Operation != nil || r.Plan != nil || r.GrantID != "" || r.Mapping == nil || !r.Mapping.Valid() {
			return errInvalid
		}
	case "native-mapping-delete":
		if r.Context != nil || r.Operation != nil || r.Plan != nil || r.GrantID != "" || !noControl(r.MappingID, 96) {
			return errInvalid
		}
	case "native-cancel":
		if !validText(r.GrantID, 512) || r.Plan != nil || r.Operation != nil || r.Context != nil {
			return errInvalid
		}
	case "native-filled":
		if !validText(r.GrantID, 512) || r.Plan != nil || r.Operation != nil || r.Context != nil || validFillReport(r.Status, r.CompletedHandles) != nil {
			return errInvalid
		}
	default:
		return errInvalid
	}
	return nil
}

// validFillReport checks the fill result that the extension reports. A fill
// that wrote something (filled, partial) lists the written handles. A fill that
// wrote nothing (cancelled, abstained) lists none.
func validFillReport(status string, handles []string) error {
	if len(handles) > 32 {
		return errInvalid
	}
	seen := map[string]bool{}
	for _, h := range handles {
		if !validText(h, 512) || seen[h] {
			return errInvalid
		}
		seen[h] = true
	}
	switch status {
	case "filled", "partial":
		if len(handles) == 0 {
			return errInvalid
		}
	case "cancelled", "abstained":
		if len(handles) != 0 {
			return errInvalid
		}
	default:
		return errInvalid
	}
	return nil
}

func validatePlan(p FillPlan) error {
	if !validText(p.GroupHandle, 512) || p.Revision < 0 || p.Submit || (p.Overwrite != "empty-only" && p.Overwrite != "explicitly-approved") || len(p.Assignments) == 0 || len(p.Assignments) > 32 {
		return errInvalid
	}
	seen := make(map[string]bool)
	counts := make(map[string]int)
	wholeOTP := 0
	for _, a := range p.Assignments {
		if !validText(a.Handle, 512) || seen[a.Handle] {
			return errInvalid
		}
		seen[a.Handle] = true
		counts[a.Source]++
		switch a.Source {
		case "username":
			if a.Role != "username" && a.Role != "email-identifier" {
				return errInvalid
			}
		case "saved-password":
			if a.Role != "current-password" {
				return errInvalid
			}
		case "generated-password":
			if a.Role != "new-password" && a.Role != "confirm-new-password" {
				return errInvalid
			}
		case "otp":
			if a.Role != "otp" && a.Role != "otp-slot" {
				return errInvalid
			}
			if a.Role == "otp" {
				wholeOTP++
			}
		default:
			return errInvalid
		}
	}
	if counts["username"] > 1 || counts["saved-password"] > 1 {
		return errInvalid
	}
	if wholeOTP > 0 && counts["otp"] != 1 {
		return errInvalid
	}
	switch p.Operation {
	case "login":
		if counts["saved-password"] != 1 || counts["generated-password"] != 0 || counts["otp"] != 0 {
			return errInvalid
		}
	case "identifier":
		if len(p.Assignments) != 1 || counts["username"] != 1 {
			return errInvalid
		}
	case "otp":
		if counts["otp"] != len(p.Assignments) {
			return errInvalid
		}
	case "manual-single-field":
		if len(p.Assignments) != 1 {
			return errInvalid
		}
	case "generate-new-password":
		if counts["generated-password"] == 0 || counts["saved-password"] != 0 || counts["otp"] != 0 {
			return errInvalid
		}
	case "change-password":
		if counts["generated-password"] == 0 || counts["saved-password"] != 1 || counts["otp"] != 0 {
			return errInvalid
		}
	default:
		return errInvalid
	}
	return nil
}

func ReadFrame(r io.Reader) ([]byte, error) {
	var head [4]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return nil, err
	}
	n := binary.LittleEndian.Uint32(head[:])
	if n == 0 || n > MaxMessageBytes {
		return nil, errInvalid
	}
	data := make([]byte, n)
	_, err := io.ReadFull(r, data)
	return data, err
}
func WriteFrame(w io.Writer, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(data) > MaxMessageBytes {
		return errInvalid
	}
	var head [4]byte
	binary.LittleEndian.PutUint32(head[:], uint32(len(data)))
	if err := writeAll(w, head[:]); err != nil {
		return err
	}
	return writeAll(w, data)
}
func writeAll(w io.Writer, data []byte) error {
	for len(data) > 0 {
		n, err := w.Write(data)
		if err != nil {
			return err
		}
		if n <= 0 || n > len(data) {
			return io.ErrShortWrite
		}
		data = data[n:]
	}
	return nil
}

// Reject duplicate keys and null/missing required fields before typed decoding.
// Encoding/json otherwise accepts duplicate keys and silently leaves zero values.
func DecodeRequest(data []byte) (Request, error) { return decodeRequest(data, false) }

// decodeRequest accepts the synthetic fixture item IDs only when fixtureIDs is set.
func decodeRequest(data []byte, fixtureIDs bool) (Request, error) {
	var r Request
	if len(data) == 0 || len(data) > MaxMessageBytes || !utf8.Valid(data) {
		return r, errInvalid
	}
	d := json.NewDecoder(bytes.NewReader(data))
	if err := checkJSON(d, 0); err != nil {
		return r, errInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return r, errInvalid
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil || required(fields, "version", "type", "requestId") != nil {
		return r, errInvalid
	}
	var kind string
	if json.Unmarshal(fields["type"], &kind) != nil {
		return r, errInvalid
	}
	if kind == "native-flow" {
		return decodeFlowEnvelope(data, fields)
	}
	allowed := map[string]bool{"version": true, "type": true, "requestId": true}
	switch kind {
	case "native-match", "native-count":
		allowed["context"] = true
		allowed["frameUrl"] = true
	case "native-approve":
		allowed["context"] = true
		allowed["plan"] = true
		allowed["itemId"] = true
		allowed["jevRoles"] = true
		allowed["frameUrl"] = true
	case "native-release":
		allowed["context"] = true
		allowed["operation"] = true
		allowed["grantId"] = true
		allowed["frameUrl"] = true
	case "native-release-identifier":
		allowed["context"] = true
		allowed["itemId"] = true
		allowed["frameUrl"] = true
	case "native-ask-jev":
		allowed["context"] = true
		allowed["form"] = true
	case "native-mappings-list":
		allowed["origin"] = true
		allowed["after"] = true
	case "native-mapping-put":
		allowed["mapping"] = true
	case "native-mapping-delete":
		allowed["mappingId"] = true
	case "native-cancel":
		allowed["grantId"] = true
	case "native-filled":
		allowed["grantId"] = true
		allowed["status"] = true
		allowed["completedHandles"] = true
	case "native-associate", "native-status", "native-lock", "native-unlock":
	default:
		return r, errInvalid
	}
	for field := range fields {
		if !allowed[field] {
			return r, errInvalid
		}
	}
	if raw, ok := fields["context"]; ok {
		if requireObject(raw, "tabId", "frameId", "registeredNonce", "navigationEpoch", "topOrigin", "frameOrigin", "privateContext") != nil || requireNullable(raw, "documentId") != nil {
			return r, errInvalid
		}
	}
	if raw, ok := fields["form"]; ok {
		if requireObject(raw, "title", "submit", "inputs") != nil {
			return r, errInvalid
		}
		var f map[string]json.RawMessage
		var inputs []json.RawMessage
		if json.Unmarshal(raw, &f) != nil || json.Unmarshal(f["inputs"], &inputs) != nil {
			return r, errInvalid
		}
		for _, in := range inputs {
			if requireObject(in, "index", "tag", "type", "name", "id", "autocomplete", "placeholder", "ariaLabel", "label", "inContainer", "flags") != nil {
				return r, errInvalid
			}
		}
	}
	if raw, ok := fields["mapping"]; ok {
		if _, err := DecodeMappingDefinition(raw); err != nil {
			return r, errInvalid
		}
	}
	if raw, ok := fields["operation"]; ok {
		if requireObject(raw, "operationId", "planDigest") != nil {
			return r, errInvalid
		}
	}
	if raw, ok := fields["plan"]; ok {
		if requireObject(raw, "groupHandle", "revision", "operationId", "planDigest", "document", "operation", "assignments", "overwrite", "submit") != nil {
			return r, errInvalid
		}
		var p map[string]json.RawMessage
		_ = json.Unmarshal(raw, &p)
		if requireObject(p["document"], "registeredNonce", "navigationEpoch", "topOrigin", "frameOrigin", "privateContext") != nil || requireNullable(p["document"], "documentId") != nil {
			return r, errInvalid
		}
		var assignments []json.RawMessage
		if json.Unmarshal(p["assignments"], &assignments) != nil {
			return r, errInvalid
		}
		for _, a := range assignments {
			if requireObject(a, "handle", "role", "source") != nil {
				return r, errInvalid
			}
		}
	}
	d = json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(&r) != nil || validateRequest(r, fixtureIDs) != nil {
		return Request{}, errInvalid
	}
	return r, nil
}
func required(m map[string]json.RawMessage, keys ...string) error {
	for _, k := range keys {
		if v, ok := m[k]; !ok || bytes.Equal(bytes.TrimSpace(v), []byte("null")) {
			return errInvalid
		}
	}
	return nil
}
func requireObject(raw json.RawMessage, keys ...string) error {
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil || m == nil {
		return errInvalid
	}
	return required(m, keys...)
}
func requireNullable(raw json.RawMessage, key string) error {
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return errInvalid
	}
	if _, ok := m[key]; !ok {
		return errInvalid
	}
	return nil
}
func checkJSON(d *json.Decoder, depth int) error {
	if depth > 16 {
		return errInvalid
	}
	t, err := d.Token()
	if err != nil {
		return err
	}
	delim, ok := t.(json.Delim)
	if !ok {
		return nil
	}
	switch delim {
	case '{':
		seen := map[string]bool{}
		for d.More() {
			key, err := d.Token()
			if err != nil {
				return err
			}
			k, ok := key.(string)
			if !ok || seen[k] {
				return errInvalid
			}
			seen[k] = true
			if err := checkJSON(d, depth+1); err != nil {
				return err
			}
		}
	case '[':
		for d.More() {
			if err := checkJSON(d, depth+1); err != nil {
				return err
			}
		}
	default:
		return errInvalid
	}
	_, err = d.Token()
	return err
}

// JevWire is the native-jev answer. It holds input numbers only. Null means
// that Jev chose no input, or that the choice failed a check.
type JevWire struct {
	Username *int    `json:"username"`
	Password *int    `json:"password"`
	SignIn   float64 `json:"signIn"`
}
