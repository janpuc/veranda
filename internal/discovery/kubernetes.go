package discovery

import (
	"context"
	"fmt"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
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

	"github.com/janpuc/veranda/internal/model"
)

var (
	httpRouteGVR = schema.GroupVersionResource{
		Group:    "gateway.networking.k8s.io",
		Version:  "v1",
		Resource: "httproutes",
	}
	verandaEntryGVR = schema.GroupVersionResource{
		Group:    "getveranda.dev",
		Version:  "v1alpha1",
		Resource: "verandaentries",
	}
)

type secretReader func(ctx context.Context, namespace, name, key string) string

func (r *Registry) startKubernetes(ctx context.Context) error {
	kubePath := ""
	syncCRD := false
	if r.cfg.Discovery.Kubernetes != nil {
		kubePath = r.cfg.Discovery.Kubernetes.Kubeconfig
		syncCRD = r.cfg.Discovery.Kubernetes.SyncCRD
	}
	restCfg, err := buildRestConfig(kubePath)
	if err != nil {
		return err
	}

	clientset, err := kubernetes.NewForConfig(restCfg)
	if err != nil {
		return fmt.Errorf("k8s clientset: %w", err)
	}

	readSecret := func(c context.Context, ns, name, key string) string {
		if ns == "" || name == "" || key == "" {
			return ""
		}
		sec, err := clientset.CoreV1().Secrets(ns).Get(c, name, metav1.GetOptions{})
		if err != nil || sec == nil {
			return ""
		}
		return strings.TrimSpace(string(sec.Data[key]))
	}

	factory := informers.NewSharedInformerFactory(clientset, 5*time.Minute)
	var syncFuncs []cache.InformerSynced

	var dynClient dynamic.Interface
	var dynFactory dynamicinformer.DynamicSharedInformerFactory
	hasRoutes := hasAPIResource(clientset.Discovery(), "gateway.networking.k8s.io/v1", "httproutes")
	hasEntries := hasAPIResource(clientset.Discovery(), "getveranda.dev/v1alpha1", "verandaentries")

	if hasRoutes || hasEntries {
		dc, err := dynamic.NewForConfig(restCfg)
		if err == nil {
			dynClient = dc
			dynFactory = dynamicinformer.NewDynamicSharedInformerFactory(dc, 5*time.Minute)
		}
	}

	syncGeneratedEntry := func(owner metav1.Object, apiVersion, kind string, app model.App, include bool) {
		if !syncCRD || !hasEntries || dynClient == nil {
			return
		}
		go r.reconcileVerandaEntry(ctx, dynClient, owner, apiVersion, kind, app, include)
	}

	ingInf := factory.Networking().V1().Ingresses().Informer()
	_, _ = ingInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc: func(obj any) {
			if ing, ok := obj.(*networkingv1.Ingress); ok {
				app, inc := ParseIngress(r.cfg.Server.AnnotationPrefix, ing, r.cfg.K8sDiscoverKind("ingress"))
				r.upsert("kubernetes", fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name), app, inc)
				syncGeneratedEntry(ing, "networking.k8s.io/v1", "Ingress", app, inc)
			}
		},
		UpdateFunc: func(_, obj any) {
			if ing, ok := obj.(*networkingv1.Ingress); ok {
				app, inc := ParseIngress(r.cfg.Server.AnnotationPrefix, ing, r.cfg.K8sDiscoverKind("ingress"))
				r.upsert("kubernetes", fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name), app, inc)
				syncGeneratedEntry(ing, "networking.k8s.io/v1", "Ingress", app, inc)
			}
		},
		DeleteFunc: func(obj any) {
			if ing, ok := unwrapObject[*networkingv1.Ingress](obj); ok {
				r.remove("kubernetes", fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name))
			}
		},
	})
	syncFuncs = append(syncFuncs, ingInf.HasSynced)

	svcInf := factory.Core().V1().Services().Informer()
	_, _ = svcInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc: func(obj any) {
			if svc, ok := obj.(*corev1.Service); ok {
				app, inc := ParseService(r.cfg.Server.AnnotationPrefix, svc, r.cfg.K8sDiscoverKind("service"))
				r.upsert("kubernetes", fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name), app, inc)
				syncGeneratedEntry(svc, "v1", "Service", app, inc)
			}
		},
		UpdateFunc: func(_, obj any) {
			if svc, ok := obj.(*corev1.Service); ok {
				app, inc := ParseService(r.cfg.Server.AnnotationPrefix, svc, r.cfg.K8sDiscoverKind("service"))
				r.upsert("kubernetes", fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name), app, inc)
				syncGeneratedEntry(svc, "v1", "Service", app, inc)
			}
		},
		DeleteFunc: func(obj any) {
			if svc, ok := unwrapObject[*corev1.Service](obj); ok {
				r.remove("kubernetes", fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name))
			}
		},
	})
	syncFuncs = append(syncFuncs, svcInf.HasSynced)

	if hasRoutes && dynFactory != nil {
		routeInf := dynFactory.ForResource(httpRouteGVR).Informer()
		_, _ = routeInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
			AddFunc: func(obj any) {
				if u, ok := obj.(*unstructured.Unstructured); ok {
					app, inc := ParseHTTPRoute(r.cfg.Server.AnnotationPrefix, u, r.cfg.K8sDiscoverKind("httproute"))
					r.upsert("kubernetes", fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName()), app, inc)
					syncGeneratedEntry(u, "gateway.networking.k8s.io/v1", "HTTPRoute", app, inc)
				}
			},
			UpdateFunc: func(_, obj any) {
				if u, ok := obj.(*unstructured.Unstructured); ok {
					app, inc := ParseHTTPRoute(r.cfg.Server.AnnotationPrefix, u, r.cfg.K8sDiscoverKind("httproute"))
					r.upsert("kubernetes", fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName()), app, inc)
					syncGeneratedEntry(u, "gateway.networking.k8s.io/v1", "HTTPRoute", app, inc)
				}
			},
			DeleteFunc: func(obj any) {
				if u, ok := unwrapObject[*unstructured.Unstructured](obj); ok {
					r.remove("kubernetes", fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName()))
				}
			},
		})
		syncFuncs = append(syncFuncs, routeInf.HasSynced)
	}

	if hasEntries && dynFactory != nil {
		entryInf := dynFactory.ForResource(verandaEntryGVR).Informer()
		_, _ = entryInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
			AddFunc: func(obj any) {
				if u, ok := obj.(*unstructured.Unstructured); ok {
					app, inc := ParseVerandaEntry(ctx, u, readSecret)
					r.upsert("crd", fmt.Sprintf("crd/%s/%s", u.GetNamespace(), u.GetName()), app, inc)
				}
			},
			UpdateFunc: func(_, obj any) {
				if u, ok := obj.(*unstructured.Unstructured); ok {
					app, inc := ParseVerandaEntry(ctx, u, readSecret)
					r.upsert("crd", fmt.Sprintf("crd/%s/%s", u.GetNamespace(), u.GetName()), app, inc)
				}
			},
			DeleteFunc: func(obj any) {
				if u, ok := unwrapObject[*unstructured.Unstructured](obj); ok {
					r.remove("crd", fmt.Sprintf("crd/%s/%s", u.GetNamespace(), u.GetName()))
				}
			},
		})
		syncFuncs = append(syncFuncs, entryInf.HasSynced)
	}

	factory.Start(ctx.Done())
	if dynFactory != nil {
		dynFactory.Start(ctx.Done())
	}

	go func() {
		if cache.WaitForCacheSync(ctx.Done(), syncFuncs...) {
			r.logger.Info("kubernetes informers synced", "verandaEntryCRD", hasEntries)
			r.notify()
		}
	}()
	return nil
}

// reconcileVerandaEntry creates/updates/deletes an owned VerandaEntry CR from an HTTPRoute, Ingress, or Service.
func (r *Registry) reconcileVerandaEntry(ctx context.Context, dc dynamic.Interface, owner metav1.Object, apiVersion, kind string, app model.App, include bool) {
	ns := owner.GetNamespace()
	crName := fmt.Sprintf("auto-%s-%s", strings.ToLower(kind), owner.GetName())
	res := dc.Resource(verandaEntryGVR).Namespace(ns)

	if !include {
		_ = res.Delete(ctx, crName, metav1.DeleteOptions{})
		return
	}

	spec := map[string]any{
		"name":     app.Name,
		"url":      app.URL,
		"category": app.Category,
		"dock":     app.Dock,
		"search":   app.Search,
		"weight":   int64(app.Weight),
	}
	if app.Description != "" {
		spec["description"] = app.Description
	}
	if app.IconSpec != "" {
		spec["icon"] = app.IconSpec
	}
	if app.Bang != "" {
		spec["bang"] = app.Bang
	}
	if app.SearchURL != "" {
		spec["searchUrl"] = app.SearchURL
	}
	if app.StatusKey != "" {
		spec["statusKey"] = app.StatusKey
	}
	if len(app.Profiles) > 0 {
		spec["profiles"] = app.Profiles
	}

	obj := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "getveranda.dev/v1alpha1",
			"kind":       "VerandaEntry",
			"metadata": map[string]any{
				"name":      crName,
				"namespace": ns,
				"labels": map[string]any{
					"getveranda.dev/generated": "true",
				},
				"ownerReferences": []any{
					map[string]any{
						"apiVersion":         apiVersion,
						"kind":               kind,
						"name":               owner.GetName(),
						"uid":                string(owner.GetUID()),
						"controller":         true,
						"blockOwnerDeletion": false,
					},
				},
			},
			"spec": spec,
		},
	}

	existing, err := res.Get(ctx, crName, metav1.GetOptions{})
	if err == nil && existing != nil {
		obj.SetResourceVersion(existing.GetResourceVersion())
		_, _ = res.Update(ctx, obj, metav1.UpdateOptions{})
		return
	}
	_, _ = res.Create(ctx, obj, metav1.CreateOptions{})
}

func ParseVerandaEntry(ctx context.Context, u *unstructured.Unstructured, readSecret secretReader) (model.App, bool) {
	ns := u.GetNamespace()
	spec, _, _ := unstructured.NestedMap(u.Object, "spec")
	if spec == nil {
		return model.App{}, false
	}

	secretRefName, _, _ := unstructured.NestedString(spec, "secretRef", "name")
	resolveField := func(field, fromField string) string {
		if v, ok := spec[field].(string); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
		if readSecret != nil {
			sName, _, _ := unstructured.NestedString(spec, fromField, "secretKeyRef", "name")
			sKey, _, _ := unstructured.NestedString(spec, fromField, "secretKeyRef", "key")
			if sName != "" && sKey != "" {
				if val := readSecret(ctx, ns, sName, sKey); val != "" {
					return val
				}
			}
			if secretRefName != "" {
				if val := readSecret(ctx, ns, secretRefName, field); val != "" {
					return val
				}
			}
		}
		return ""
	}

	appURL := resolveField("url", "urlFrom")
	if appURL == "" {
		return model.App{}, false
	}
	name := resolveField("name", "nameFrom")
	if name == "" {
		name = deriveDisplayName(u.GetName(), appURL)
	}
	cat, _, _ := unstructured.NestedString(spec, "category")
	if cat == "" {
		cat = titleCase(ns)
	}
	if cat == "" {
		cat = "Apps"
	}

	weight := 100
	if wVal, found, _ := unstructured.NestedInt64(spec, "weight"); found {
		weight = int(wVal)
	}
	dockRaw, _, _ := unstructured.NestedString(spec, "dock")
	searchRaw, _, _ := unstructured.NestedString(spec, "search")
	statusKey, _, _ := unstructured.NestedString(spec, "statusKey")
	profiles, _, _ := unstructured.NestedStringSlice(spec, "profiles")

	var profileRules map[string]model.ProfileRule
	if rawRules, found, _ := unstructured.NestedMap(spec, "profileRules"); found && len(rawRules) > 0 {
		profileRules = make(map[string]model.ProfileRule, len(rawRules))
		for pid, raw := range rawRules {
			rm, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			var rule model.ProfileRule
			if h, ok := rm["hidden"].(bool); ok {
				rule.Hidden = &h
			}
			if d, ok := rm["dock"].(string); ok && d != "" {
				rule.Dock = normalizeDock(d)
			}
			if s, ok := rm["search"].(string); ok && s != "" {
				rule.Search = normalizeSearch(s)
			}
			if w, ok := rm["weight"].(int64); ok {
				wi := int(w)
				rule.Weight = &wi
			} else if wf, ok := rm["weight"].(float64); ok {
				wi := int(wf)
				rule.Weight = &wi
			}
			profileRules[strings.ToLower(pid)] = rule
		}
	}

	return model.App{
		ID:           fmt.Sprintf("crd/%s/%s", ns, u.GetName()),
		Name:         name,
		Category:     cat,
		Description:  resolveField("description", "descriptionFrom"),
		URL:          appURL,
		SearchURL:    resolveField("searchUrl", "searchUrlFrom"),
		IconSpec:     resolveField("icon", "iconFrom"),
		Bang:         strings.ToLower(strings.TrimPrefix(resolveField("bang", "bangFrom"), "!")),
		Dock:         normalizeDock(dockRaw),
		Search:       normalizeSearch(searchRaw),
		Weight:       weight,
		Profiles:     normalizeProfiles(profiles),
		ProfileRules: profileRules,
		StatusKey:    statusKey,
		Status:       "ok",
		Source:       "crd",
	}, true
}

func ParseHTTPRoute(prefix string, u *unstructured.Unstructured, discoverDefault bool) (model.App, bool) {
	var defaultURL string
	hostnames, _, _ := unstructured.NestedStringSlice(u.Object, "spec", "hostnames")
	if len(hostnames) > 0 && strings.TrimSpace(hostnames[0]) != "" {
		defaultURL = "https://" + strings.TrimSpace(hostnames[0]) + firstHTTPRoutePath(u.Object)
	}
	return parseMetadataApp(
		prefix,
		fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName()),
		u.GetNamespace(),
		u.GetName(),
		defaultURL,
		"kubernetes",
		u.GetAnnotations(),
		discoverDefault,
	)
}

func ParseIngress(prefix string, ing *networkingv1.Ingress, discoverDefault bool) (model.App, bool) {
	var defaultURL string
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
		defaultURL = "https://" + strings.TrimSpace(rule.Host) + path
		break
	}
	return parseMetadataApp(
		prefix,
		fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name),
		ing.Namespace,
		ing.Name,
		defaultURL,
		"kubernetes",
		ing.GetAnnotations(),
		discoverDefault,
	)
}

func ParseService(prefix string, svc *corev1.Service, discoverDefault bool) (model.App, bool) {
	return parseMetadataApp(
		prefix,
		fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name),
		svc.Namespace,
		svc.Name,
		"",
		"kubernetes",
		svc.GetAnnotations(),
		discoverDefault,
	)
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

func hasAPIResource(dc discovery.DiscoveryInterface, groupVersion, resource string) bool {
	resList, err := dc.ServerResourcesForGroupVersion(groupVersion)
	if err != nil || resList == nil {
		return false
	}
	for _, r := range resList.APIResources {
		if r.Name == resource {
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
