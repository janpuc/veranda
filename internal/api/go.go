package api

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/janpuc/veranda/internal/model"
	"github.com/janpuc/veranda/internal/store"
)

const suggestUpstreamTimeout = 250 * time.Millisecond

func (s *Server) handleGo(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	rawQuery := strings.TrimSpace(r.URL.Query().Get("q"))
	if rawQuery == "" {
		http.Redirect(w, r, "/", http.StatusFound)
		return
	}

	user := s.auth.ResolveUserWithQueryToken(r)

	// Authenticated-only address-bar workflows
	if user != nil {
		if strings.HasPrefix(rawQuery, "?") {
			askQuery := strings.TrimSpace(rawQuery[1:])
			if askQuery != "" {
				http.Redirect(w, r, "/?ask="+url.QueryEscape(askQuery), http.StatusFound)
				return
			}
		}

		lower := strings.ToLower(rawQuery)
		if strings.HasPrefix(lower, "!save ") && s.plugins.BookmarksEnabled() {
			target := strings.TrimSpace(rawQuery[6:])
			if target != "" {
				if err := s.plugins.SaveBookmark(r.Context(), target); err != nil {
					s.logger.Warn("go !save failed", "error", err)
					http.Redirect(w, r, "/?save_error=1", http.StatusFound)
					return
				}
				http.Redirect(w, r, "/?saved=1", http.StatusFound)
				return
			}
		}

		// Declarative custom commands (e.g. !clip <text>)
		for _, cmd := range s.plugins.Commands() {
			trig := strings.ToLower(cmd.Trigger)
			if lower == trig || strings.HasPrefix(lower, trig+" ") {
				arg := strings.TrimSpace(rawQuery[len(cmd.Trigger):])
				if toast, err := s.plugins.ExecuteCustomCommand(r.Context(), cmd.ID, arg); err == nil {
					http.Redirect(w, r, "/?notice="+url.QueryEscape(toast), http.StatusFound)
					return
				}
				http.Redirect(w, r, "/?save_error=1", http.StatusFound)
				return
			}
		}
	}

	// Resolve bangs: public built-in bangs always work, private app and custom bangs when authenticated
	if strings.HasPrefix(rawQuery, "!") {
		bangs := s.bangsForUser(r.Context(), user)
		if target, b, ok := resolveBangURL(rawQuery, bangs); ok {
			if user != nil && b.Source == "app" && r.URL.Query().Get("notrack") != "1" {
				_ = s.store.RecordVisit(r.Context(), user.ID, model.HistoryEntry{
					URL:     target,
					AppID:   b.AppID,
					Title:   b.Name,
					IconURL: b.IconURL,
				})
			}
			http.Redirect(w, r, target, http.StatusFound)
			return
		}
	}

	http.Redirect(w, r, formatSearchURL(s.cfg.Server.SearchURL, rawQuery), http.StatusFound)
}

func (s *Server) handleGoSuggest(w http.ResponseWriter, r *http.Request) {
	rawQuery := r.URL.Query().Get("q")
	trimmed := strings.TrimSpace(rawQuery)
	if trimmed == "" {
		writeSuggestJSON(w, rawQuery, []string{})
		return
	}

	user := s.auth.ResolveUserWithQueryToken(r)
	suggestions := make([]string, 0, 10)
	seen := make(map[string]struct{}, 12)
	add := func(val string) {
		val = strings.TrimSpace(val)
		if val == "" {
			return
		}
		key := strings.ToLower(val)
		if _, exists := seen[key]; exists {
			return
		}
		seen[key] = struct{}{}
		suggestions = append(suggestions, val)
	}

	if strings.HasPrefix(trimmed, "!") {
		partial := strings.ToLower(strings.TrimPrefix(trimmed, "!"))
		if !strings.Contains(partial, " ") {
			for _, b := range s.bangsForUser(r.Context(), user) {
				if partial == "" || strings.HasPrefix(b.Trigger, partial) || strings.Contains(strings.ToLower(b.Name), partial) {
					add("!" + b.Trigger + " ")
				}
			}
		}
		if len(suggestions) > 8 {
			suggestions = suggestions[:8]
		}
		writeSuggestJSON(w, rawQuery, suggestions)
		return
	}

	if strings.HasPrefix(trimmed, "?") || strings.HasPrefix(trimmed, ">") {
		writeSuggestJSON(w, rawQuery, suggestions)
		return
	}

	if user != nil {
		prefs, err := s.store.GetPrefs(r.Context(), user.ID)
		if err != nil {
			prefs = store.DefaultPrefs()
		}
		lowerQ := strings.ToLower(trimmed)
		for _, app := range s.resolvedApps(prefs) {
			if app.Search == "exclude" {
				continue
			}
			nameLower := strings.ToLower(app.Name)
			bangLower := strings.ToLower(app.Bang)
			if strings.Contains(nameLower, lowerQ) || (bangLower != "" && strings.HasPrefix(bangLower, lowerQ)) {
				if app.Bang != "" {
					add("!" + app.Bang)
				} else {
					add(app.Name)
				}
			}
			if len(suggestions) >= 4 {
				break
			}
		}
		if hist, err := s.store.ListHistory(r.Context(), user.ID, 200); err == nil {
			for _, h := range hist {
				host := strings.TrimPrefix(strings.ToLower(h.Host), "www.")
				if host != "" && strings.HasPrefix(host, lowerQ) {
					add(host)
					if len(suggestions) >= 6 {
						break
					}
				}
			}
		}
	}

	if suggestTmpl := s.effectiveSuggestURL(); suggestTmpl != "" {
		upstream := s.fetchUpstreamSuggestions(r.Context(), suggestTmpl, trimmed)
		for _, item := range upstream {
			add(item)
			if len(suggestions) >= 10 {
				break
			}
		}
	}

	writeSuggestJSON(w, rawQuery, suggestions)
}

func (s *Server) handleOpenSearch(w http.ResponseWriter, r *http.Request) {
	base := s.requestBaseURL(r)

	type openSearchImage struct {
		Width  int    `xml:"width,attr"`
		Height int    `xml:"height,attr"`
		Type   string `xml:"type,attr"`
		URL    string `xml:",chardata"`
	}
	type openSearchURL struct {
		Type     string `xml:"type,attr"`
		Method   string `xml:"method,attr,omitempty"`
		Rel      string `xml:"rel,attr,omitempty"`
		Template string `xml:"template,attr"`
	}
	type openSearchDoc struct {
		XMLName       xml.Name        `xml:"OpenSearchDescription"`
		Xmlns         string          `xml:"xmlns,attr"`
		ShortName     string          `xml:"ShortName"`
		Description   string          `xml:"Description"`
		InputEncoding string          `xml:"InputEncoding"`
		Image         openSearchImage `xml:"Image"`
		URLs          []openSearchURL `xml:"Url"`
	}

	doc := openSearchDoc{
		Xmlns:         "http://a9.com/-/spec/opensearch/1.1/",
		ShortName:     "Veranda",
		Description:   "Veranda personal search and bangs",
		InputEncoding: "UTF-8",
		Image: openSearchImage{
			Width:  64,
			Height: 64,
			Type:   "image/svg+xml",
			URL:    base + "/icons/veranda.svg",
		},
		URLs: []openSearchURL{
			{Type: "text/html", Method: "get", Template: base + "/go?q={searchTerms}"},
			{Type: "application/x-suggestions+json", Method: "get", Template: base + "/go/suggest?q={searchTerms}"},
			{Type: "application/opensearchdescription+xml", Rel: "self", Template: base + "/opensearch.xml"},
		},
	}

	out, err := xml.MarshalIndent(doc, "", "  ")
	if err != nil {
		http.Error(w, "failed rendering opensearch descriptor", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/opensearchdescription+xml; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	_, _ = w.Write([]byte(xml.Header))
	_, _ = w.Write(out)
}

func (s *Server) bangsForUser(ctx context.Context, user *store.User) []model.Bang {
	if user == nil {
		return buildBangs(nil, s.cfg.Bangs, nil)
	}
	prefs, err := s.store.GetPrefs(ctx, user.ID)
	if err != nil {
		prefs = store.DefaultPrefs()
	}
	return buildBangs(s.resolvedApps(prefs), s.cfg.Bangs, prefs.CustomBangs)
}

func bangMatchesTrigger(b model.Bang, trig string) bool {
	if b.Trigger == trig {
		return true
	}
	for _, a := range b.Aliases {
		if a == trig {
			return true
		}
	}
	return false
}

func resolveBangURL(rawQuery string, bangs []model.Bang) (string, model.Bang, bool) {
	trimmed := strings.TrimSpace(rawQuery)
	if !strings.HasPrefix(trimmed, "!") {
		return "", model.Bang{}, false
	}
	rest := trimmed[1:]
	var trigger, query string
	if idx := strings.IndexAny(rest, " \t"); idx >= 0 {
		trigger = strings.ToLower(rest[:idx])
		query = strings.TrimSpace(rest[idx+1:])
	} else {
		trigger = strings.ToLower(rest)
	}
	if trigger == "" {
		return "", model.Bang{}, false
	}

	for _, b := range bangs {
		if !bangMatchesTrigger(b, trigger) {
			continue
		}
		if strings.Contains(b.URLTemplate, "{query}") {
			if query != "" {
				return strings.ReplaceAll(b.URLTemplate, "{query}", url.QueryEscape(query)), b, true
			}
			if b.OpenURL != "" {
				return b.OpenURL, b, true
			}
			if u, err := url.Parse(b.URLTemplate); err == nil && u.Scheme != "" && u.Host != "" {
				return u.Scheme + "://" + u.Host, b, true
			}
			return strings.ReplaceAll(b.URLTemplate, "{query}", ""), b, true
		}
		// Open-only app bang: only redirect when no search query follows
		if query != "" {
			return "", model.Bang{}, false
		}
		if b.OpenURL != "" {
			return b.OpenURL, b, true
		}
		return b.URLTemplate, b, true
	}
	return "", model.Bang{}, false
}

func formatSearchURL(template, query string) string {
	tmpl := strings.TrimSpace(template)
	if tmpl == "" {
		tmpl = "https://www.google.com/search?q={query}"
	}
	encoded := url.QueryEscape(query)
	if strings.Contains(tmpl, "{query}") {
		return strings.ReplaceAll(tmpl, "{query}", encoded)
	}
	return tmpl + encoded
}

func (s *Server) effectiveSuggestURL() string {
	if strings.EqualFold(s.cfg.Server.SuggestURL, "off") || strings.EqualFold(s.cfg.Server.SuggestURL, "none") {
		return ""
	}
	if s.cfg.Server.SuggestURL != "" {
		return s.cfg.Server.SuggestURL
	}
	u, err := url.Parse(s.cfg.Server.SearchURL)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if host == "www.google.com" || host == "google.com" {
		return ""
	}
	if strings.HasSuffix(strings.TrimRight(u.Path, "/"), "/search") {
		basePath := strings.TrimSuffix(strings.TrimRight(u.Path, "/"), "/search")
		return fmt.Sprintf("%s://%s%s/autocompleter?q={query}", u.Scheme, u.Host, basePath)
	}
	return ""
}

func (s *Server) fetchUpstreamSuggestions(parentCtx context.Context, tmpl, query string) []string {
	ctx, cancel := context.WithTimeout(parentCtx, suggestUpstreamTimeout)
	defer cancel()

	endpoint := formatSearchURL(tmpl, query)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Veranda/2.0")

	resp, err := s.suggestClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return nil
	}
	return parseOpenSearchSuggestions(body)
}

func parseOpenSearchSuggestions(body []byte) []string {
	var tuple []json.RawMessage
	if err := json.Unmarshal(body, &tuple); err != nil {
		return nil
	}
	if len(tuple) >= 2 {
		var items []string
		if err := json.Unmarshal(tuple[1], &items); err == nil {
			return items
		}
	}
	var flat []string
	if err := json.Unmarshal(body, &flat); err == nil {
		return flat
	}
	return nil
}

func (s *Server) requestBaseURL(r *http.Request) string {
	if s.cfg.Server.PublicURL != "" {
		return strings.TrimRight(s.cfg.Server.PublicURL, "/")
	}
	scheme := "https"
	if proto := r.Header.Get("X-Forwarded-Proto"); proto != "" {
		scheme = proto
	} else if r.TLS == nil {
		scheme = "http"
	}
	return scheme + "://" + r.Host
}

func writeSuggestJSON(w http.ResponseWriter, query string, suggestions []string) {
	if suggestions == nil {
		suggestions = []string{}
	}
	w.Header().Set("Content-Type", "application/x-suggestions+json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode([]any{query, suggestions})
}
