package k8s

import (
	"context"
	"fmt"
	"log/slog"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/dynamic/dynamicinformer"
	"k8s.io/client-go/informers"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"
	"k8s.io/client-go/tools/clientcmd"

	"github.com/janpuc/veranda/internal/config"
)

const AnnotationPrefix = "veranda.janpuc.com/"

var httpRouteGVR = schema.GroupVersionResource{
	Group:    "gateway.networking.k8s.io",
	Version:  "v1",
	Resource: "httproutes",
}

var reservedBangs = map[string]struct{}{
	"g":    {},
	"b":    {},
	"gmap": {},
	"gh":   {},
	"yt":   {},
	"w":    {},
	"m":    {},
	"r":    {},
	"save": {},
}

type App struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Group       string   `json:"group"`
	Description string   `json:"description,omitempty"`
	URL         string   `json:"url"`
	IconSpec    string   `json:"-"`
	IconURL     string   `json:"iconUrl"`
	Bang        string   `json:"bang,omitempty"`
	Dock        bool     `json:"dock"`
	Order       int      `json:"order"`
	Modes       []string `json:"modes"`
	GatusKey    string   `json:"-"`
	Status      string   `json:"status"`
	Source      string   `json:"source"`
}

type Discoverer struct {
	cfg    *config.Config
	logger *slog.Logger

	mu       sync.RWMutex
	items    map[string]App
	synced   bool
	onChange func()
}

func NewDiscoverer(cfg *config.Config, logger *slog.Logger, onChange func()) *Discoverer {
	d := &Discoverer{
		cfg:      cfg,
		logger:   logger,
		items:    make(map[string]App),
		onChange: onChange,
	}
	if cfg.DemoApps {
		for _, a := range demoApps() {
			d.items[a.ID] = a
		}
		d.synced = true
	}
	return d
}

func (d *Discoverer) Synced() bool {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.synced
}

func (d *Discoverer) Apps() []App {
	d.mu.RLock()
	raw := make([]App, 0, len(d.items))
	for _, a := range d.items {
		raw = append(raw, a)
	}
	d.mu.RUnlock()

	sort.Slice(raw, func(i, j int) bool {
		if raw[i].Order != raw[j].Order {
			return raw[i].Order < raw[j].Order
		}
		if raw[i].Group != raw[j].Group {
			return raw[i].Group < raw[j].Group
		}
		if raw[i].Name != raw[j].Name {
			return raw[i].Name < raw[j].Name
		}
		return raw[i].ID < raw[j].ID
	})

	assignAutoBangs(raw)
	return raw
}

func (d *Discoverer) Start(ctx context.Context) error {
	if d.cfg.K8sDisabled {
		d.mu.Lock()
		d.synced = true
		d.mu.Unlock()
		d.logger.Info("kubernetes discovery disabled")
		return nil
	}

	restCfg, err := buildRestConfig(d.cfg.Kubeconfig)
	if err != nil {
		d.logger.Warn("kubernetes config unavailable, running without cluster discovery", "error", err)
		d.mu.Lock()
		d.synced = true
		d.mu.Unlock()
		return nil
	}

	clientset, err := kubernetes.NewForConfig(restCfg)
	if err != nil {
		return fmt.Errorf("k8s clientset: %w", err)
	}

	factory := informers.NewSharedInformerFactory(clientset, 5*time.Minute)
	var syncFuncs []cache.InformerSynced

	// Ingress informer
	ingInf := factory.Networking().V1().Ingresses().Informer()
	_, _ = ingInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    func(obj any) { d.handleIngress(obj) },
		UpdateFunc: func(_, obj any) { d.handleIngress(obj) },
		DeleteFunc: func(obj any) { d.deleteIngress(obj) },
	})
	syncFuncs = append(syncFuncs, ingInf.HasSynced)

	// Service informer
	svcInf := factory.Core().V1().Services().Informer()
	_, _ = svcInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    func(obj any) { d.handleService(obj) },
		UpdateFunc: func(_, obj any) { d.handleService(obj) },
		DeleteFunc: func(obj any) { d.deleteService(obj) },
	})
	syncFuncs = append(syncFuncs, svcInf.HasSynced)

	// Gateway API HTTPRoute dynamic informer (only if CRD exists)
	var dynFactory dynamicinformer.DynamicSharedInformerFactory
	if hasHTTPRouteCRD(clientset.Discovery()) {
		dynClient, err := dynamic.NewForConfig(restCfg)
		if err != nil {
			d.logger.Warn("failed to create dynamic client for HTTPRoute", "error", err)
		} else {
			dynFactory = dynamicinformer.NewDynamicSharedInformerFactory(dynClient, 5*time.Minute)
			routeInf := dynFactory.ForResource(httpRouteGVR).Informer()
			_, _ = routeInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
				AddFunc:    func(obj any) { d.handleHTTPRoute(obj) },
				UpdateFunc: func(_, obj any) { d.handleHTTPRoute(obj) },
				DeleteFunc: func(obj any) { d.deleteHTTPRoute(obj) },
			})
			syncFuncs = append(syncFuncs, routeInf.HasSynced)
		}
	} else {
		d.logger.Info("gateway.networking.k8s.io/v1 HTTPRoute CRD not found, skipping HTTPRoute informer")
	}

	factory.Start(ctx.Done())
	if dynFactory != nil {
		dynFactory.Start(ctx.Done())
	}

	go func() {
		if cache.WaitForCacheSync(ctx.Done(), syncFuncs...) {
			d.mu.Lock()
			d.synced = true
			d.mu.Unlock()
			d.logger.Info("kubernetes informers synced")
			d.notify()
		}
	}()

	return nil
}

func (d *Discoverer) handleHTTPRoute(obj any) {
	u, ok := obj.(*unstructured.Unstructured)
	if !ok {
		return
	}
	id := fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName())
	app, include := ParseHTTPRoute(u, d.cfg.DiscoverKind("httproute"))
	d.upsertOrDelete(id, app, include)
}

func (d *Discoverer) deleteHTTPRoute(obj any) {
	if u, ok := unwrapObject[*unstructured.Unstructured](obj); ok {
		d.remove(fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName()))
	}
}

func (d *Discoverer) handleIngress(obj any) {
	ing, ok := obj.(*networkingv1.Ingress)
	if !ok {
		return
	}
	id := fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name)
	app, include := ParseIngress(ing, d.cfg.DiscoverKind("ingress"))
	d.upsertOrDelete(id, app, include)
}

func (d *Discoverer) deleteIngress(obj any) {
	if ing, ok := unwrapObject[*networkingv1.Ingress](obj); ok {
		d.remove(fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name))
	}
}

func (d *Discoverer) handleService(obj any) {
	svc, ok := obj.(*corev1.Service)
	if !ok {
		return
	}
	id := fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name)
	app, include := ParseService(svc, d.cfg.DiscoverKind("service"))
	d.upsertOrDelete(id, app, include)
}

func (d *Discoverer) deleteService(obj any) {
	if svc, ok := unwrapObject[*corev1.Service](obj); ok {
		d.remove(fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name))
	}
}

func (d *Discoverer) upsertOrDelete(id string, app App, include bool) {
	d.mu.Lock()
	if include {
		d.items[id] = app
	} else {
		delete(d.items, id)
	}
	d.mu.Unlock()
	d.notify()
}

func (d *Discoverer) remove(id string) {
	d.mu.Lock()
	delete(d.items, id)
	d.mu.Unlock()
	d.notify()
}

func (d *Discoverer) notify() {
	if d.onChange != nil {
		d.onChange()
	}
}

func ParseHTTPRoute(u *unstructured.Unstructured, discoverDefault bool) (App, bool) {
	anns := u.GetAnnotations()
	if !shouldInclude(anns, discoverDefault) {
		return App{}, false
	}

	var defaultURL string
	hostnames, _, _ := unstructured.NestedStringSlice(u.Object, "spec", "hostnames")
	if len(hostnames) > 0 && strings.TrimSpace(hostnames[0]) != "" {
		pathPrefix := firstHTTPRoutePath(u.Object)
		defaultURL = "https://" + strings.TrimSpace(hostnames[0]) + pathPrefix
	}
	return buildApp(
		fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName()),
		u.GetNamespace(),
		u.GetName(),
		defaultURL,
		"httproute",
		anns,
	)
}

func ParseIngress(ing *networkingv1.Ingress, discoverDefault bool) (App, bool) {
	anns := ing.GetAnnotations()
	if !shouldInclude(anns, discoverDefault) {
		return App{}, false
	}

	var defaultURL string
	scheme := "https"
	if len(ing.Spec.TLS) == 0 && len(ing.Spec.Rules) > 0 {
		scheme = "https"
	}
	for _, rule := range ing.Spec.Rules {
		if strings.TrimSpace(rule.Host) == "" {
			continue
		}
		path := ""
		if rule.HTTP != nil && len(rule.HTTP.Paths) > 0 {
			p := rule.HTTP.Paths[0].Path
			if p != "" && p != "/" {
				path = p
			}
		}
		defaultURL = scheme + "://" + strings.TrimSpace(rule.Host) + path
		break
	}
	return buildApp(
		fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name),
		ing.Namespace,
		ing.Name,
		defaultURL,
		"ingress",
		anns,
	)
}

func ParseService(svc *corev1.Service, discoverDefault bool) (App, bool) {
	anns := svc.GetAnnotations()
	if !shouldInclude(anns, discoverDefault) {
		return App{}, false
	}
	return buildApp(
		fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name),
		svc.Namespace,
		svc.Name,
		"",
		"service",
		anns,
	)
}

func shouldInclude(anns map[string]string, discoverDefault bool) bool {
	if strings.EqualFold(anns[AnnotationPrefix+"hidden"], "true") {
		return false
	}
	if enabled, ok := anns[AnnotationPrefix+"enabled"]; ok {
		return strings.EqualFold(strings.TrimSpace(enabled), "true")
	}
	return discoverDefault
}

func buildApp(id, namespace, name, defaultURL, source string, anns map[string]string) (App, bool) {
	appURL := strings.TrimSpace(anns[AnnotationPrefix+"url"])
	if appURL == "" {
		appURL = defaultURL
	}
	if appURL == "" {
		return App{}, false
	}

	displayName := strings.TrimSpace(anns[AnnotationPrefix+"name"])
	if displayName == "" {
		displayName = deriveDisplayName(name, appURL)
	}

	group := strings.TrimSpace(anns[AnnotationPrefix+"group"])
	if group == "" {
		group = titleCase(namespace)
	}

	order := 100
	if rawOrder := strings.TrimSpace(anns[AnnotationPrefix+"order"]); rawOrder != "" {
		if n, err := strconv.Atoi(rawOrder); err == nil {
			order = n
		}
	}

	dock := strings.EqualFold(strings.TrimSpace(anns[AnnotationPrefix+"dock"]), "true")

	modes := parseModes(anns[AnnotationPrefix+"modes"])
	bang := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(anns[AnnotationPrefix+"bang"]), "!"))

	return App{
		ID:          id,
		Name:        displayName,
		Group:       group,
		Description: strings.TrimSpace(anns[AnnotationPrefix+"description"]),
		URL:         appURL,
		IconSpec:    strings.TrimSpace(anns[AnnotationPrefix+"icon"]),
		Bang:        bang,
		Dock:        dock,
		Order:       order,
		Modes:       modes,
		GatusKey:    strings.TrimSpace(anns[AnnotationPrefix+"gatus"]),
		Status:      "ok",
		Source:      source,
	}, true
}

func firstHTTPRoutePath(obj map[string]any) string {
	rules, found, err := unstructured.NestedSlice(obj, "spec", "rules")
	if err != nil || !found || len(rules) == 0 {
		return ""
	}
	ruleMap, ok := rules[0].(map[string]any)
	if !ok {
		return ""
	}
	matches, found, err := unstructured.NestedSlice(ruleMap, "matches")
	if err != nil || !found || len(matches) == 0 {
		return ""
	}
	matchMap, ok := matches[0].(map[string]any)
	if !ok {
		return ""
	}
	val, _, _ := unstructured.NestedString(matchMap, "path", "value")
	if val == "" || val == "/" {
		return ""
	}
	return val
}

func deriveDisplayName(resourceName, rawURL string) string {
	base := resourceName
	if strings.HasSuffix(base, "-route") {
		base = strings.TrimSuffix(base, "-route")
	} else if strings.HasSuffix(base, "-httproute") {
		base = strings.TrimSuffix(base, "-httproute")
	} else if strings.HasSuffix(base, "-ingress") {
		base = strings.TrimSuffix(base, "-ingress")
	}
	if base == "" {
		if u, err := url.Parse(rawURL); err == nil && u.Hostname() != "" {
			parts := strings.Split(u.Hostname(), ".")
			base = parts[0]
		}
	}
	return titleCase(base)
}

func titleCase(s string) string {
	parts := strings.FieldsFunc(s, func(r rune) bool {
		return r == '-' || r == '_' || r == '.' || unicode.IsSpace(r)
	})
	for i, p := range parts {
		runes := []rune(p)
		if len(runes) == 0 {
			continue
		}
		runes[0] = unicode.ToUpper(runes[0])
		parts[i] = string(runes)
	}
	return strings.Join(parts, " ")
}

func parseModes(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{"chill", "work"}
	}
	var out []string
	for _, p := range strings.Split(raw, ",") {
		m := strings.ToLower(strings.TrimSpace(p))
		if m == "chill" || m == "work" {
			out = append(out, m)
		}
	}
	if len(out) == 0 {
		return []string{"chill", "work"}
	}
	return out
}

func assignAutoBangs(apps []App) {
	used := make(map[string]struct{}, len(reservedBangs)+len(apps))
	for k := range reservedBangs {
		used[k] = struct{}{}
	}
	for _, a := range apps {
		if a.Bang != "" {
			used[a.Bang] = struct{}{}
		}
	}

	for i := range apps {
		if apps[i].Bang != "" {
			continue
		}
		cand := nextAutoBang(apps[i].Name, used)
		if cand != "" {
			apps[i].Bang = cand
			used[cand] = struct{}{}
		}
	}
}

func nextAutoBang(name string, used map[string]struct{}) string {
	words := strings.FieldsFunc(strings.ToLower(name), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
	if len(words) == 0 {
		return ""
	}
	var candidates []string
	if len(words) >= 2 {
		var initials strings.Builder
		for _, w := range words {
			initials.WriteByte(w[0])
		}
		candidates = append(candidates, initials.String())
	}
	first := words[0]
	for n := 1; n <= len(first) && n <= 4; n++ {
		candidates = append(candidates, first[:n])
	}
	joined := strings.Join(words, "")
	if len(joined) > 4 {
		candidates = append(candidates, joined[:4])
	}
	candidates = append(candidates, joined)

	for _, c := range candidates {
		if c == "" {
			continue
		}
		if _, exists := used[c]; !exists {
			return c
		}
	}
	return ""
}

func hasHTTPRouteCRD(dc discovery.DiscoveryInterface) bool {
	resList, err := dc.ServerResourcesForGroupVersion("gateway.networking.k8s.io/v1")
	if err != nil || resList == nil {
		return false
	}
	for _, r := range resList.APIResources {
		if r.Name == "httproutes" {
			return true
		}
	}
	return false
}

func buildRestConfig(kubeconfigPath string) (*rest.Config, error) {
	if kubeconfigPath != "" {
		return clientcmd.BuildConfigFromFlags("", kubeconfigPath)
	}
	if cfg, err := rest.InClusterConfig(); err == nil {
		return cfg, nil
	}
	loadingRules := clientcmd.NewDefaultClientConfigLoadingRules()
	return clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, &clientcmd.ConfigOverrides{}).ClientConfig()
}

func unwrapObject[T any](obj any) (T, bool) {
	if v, ok := obj.(T); ok {
		return v, true
	}
	if tomb, ok := obj.(cache.DeletedFinalStateUnknown); ok {
		if v, ok := tomb.Obj.(T); ok {
			return v, true
		}
	}
	var zero T
	return zero, false
}

func demoApps() []App {
	return []App{
		{
			ID:          "demo/media/plex",
			Name:        "Plex",
			Group:       "Media",
			Description: "Movies and TV streaming",
			URL:         "https://plex.example.com",
			IconSpec:    "plex",
			Bang:        "p",
			Dock:        true,
			Order:       10,
			Modes:       []string{"chill"},
			Status:      "ok",
			Source:      "demo",
		},
		{
			ID:          "demo/home/home-assistant",
			Name:        "Home Assistant",
			Group:       "Home",
			Description: "Lights, climate, and automations",
			URL:         "https://ha.example.com",
			IconSpec:    "home-assistant",
			Bang:        "ha",
			Dock:        true,
			Order:       20,
			Modes:       []string{"chill", "work"},
			Status:      "ok",
			Source:      "demo",
		},
		{
			ID:          "demo/apps/karakeep",
			Name:        "Karakeep",
			Group:       "Reading",
			Description: "Saved articles and bookmarks",
			URL:         "https://karakeep.example.com",
			IconSpec:    "karakeep",
			Bang:        "k",
			Dock:        true,
			Order:       30,
			Modes:       []string{"chill", "work"},
			Status:      "ok",
			Source:      "demo",
		},
		{
			ID:          "demo/observability/grafana",
			Name:        "Grafana",
			Group:       "Observability",
			Description: "Cluster metrics and dashboards",
			URL:         "https://grafana.example.com",
			IconSpec:    "grafana",
			Bang:        "gr",
			Dock:        true,
			Order:       40,
			Modes:       []string{"work"},
			Status:      "ok",
			Source:      "demo",
		},
		{
			ID:          "demo/photos/immich",
			Name:        "Immich",
			Group:       "Media",
			Description: "Photo and video library",
			URL:         "https://immich.example.com",
			IconSpec:    "immich",
			Bang:        "im",
			Dock:        true,
			Order:       50,
			Modes:       []string{"chill", "work"},
			Status:      "ok",
			Source:      "demo",
		},
		{
			ID:          "demo/dev/forgejo",
			Name:        "Forgejo",
			Group:       "Dev",
			Description: "Git repositories and CI",
			URL:         "https://git.example.com",
			IconSpec:    "forgejo",
			Bang:        "fg",
			Dock:        true,
			Order:       60,
			Modes:       []string{"work"},
			Status:      "ok",
			Source:      "demo",
		},
	}
}
