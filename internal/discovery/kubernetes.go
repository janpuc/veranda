package discovery

import (
	"context"
	"fmt"
	"strings"
	"time"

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

	"github.com/janpuc/veranda/internal/model"
)

var httpRouteGVR = schema.GroupVersionResource{
	Group:    "gateway.networking.k8s.io",
	Version:  "v1",
	Resource: "httproutes",
}

func (r *Registry) startKubernetes(ctx context.Context) error {
	kubePath := ""
	if r.cfg.Discovery.Kubernetes != nil {
		kubePath = r.cfg.Discovery.Kubernetes.Kubeconfig
	}
	restCfg, err := buildRestConfig(kubePath)
	if err != nil {
		return err
	}

	clientset, err := kubernetes.NewForConfig(restCfg)
	if err != nil {
		return fmt.Errorf("k8s clientset: %w", err)
	}

	factory := informers.NewSharedInformerFactory(clientset, 5*time.Minute)
	var syncFuncs []cache.InformerSynced

	ingInf := factory.Networking().V1().Ingresses().Informer()
	_, _ = ingInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    func(obj any) { r.handleIngress(obj) },
		UpdateFunc: func(_, obj any) { r.handleIngress(obj) },
		DeleteFunc: func(obj any) {
			if ing, ok := unwrapObject[*networkingv1.Ingress](obj); ok {
				r.remove("kubernetes", fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name))
			}
		},
	})
	syncFuncs = append(syncFuncs, ingInf.HasSynced)

	svcInf := factory.Core().V1().Services().Informer()
	_, _ = svcInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    func(obj any) { r.handleService(obj) },
		UpdateFunc: func(_, obj any) { r.handleService(obj) },
		DeleteFunc: func(obj any) {
			if svc, ok := unwrapObject[*corev1.Service](obj); ok {
				r.remove("kubernetes", fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name))
			}
		},
	})
	syncFuncs = append(syncFuncs, svcInf.HasSynced)

	var dynFactory dynamicinformer.DynamicSharedInformerFactory
	if hasHTTPRouteCRD(clientset.Discovery()) {
		if dynClient, err := dynamic.NewForConfig(restCfg); err == nil {
			dynFactory = dynamicinformer.NewDynamicSharedInformerFactory(dynClient, 5*time.Minute)
			routeInf := dynFactory.ForResource(httpRouteGVR).Informer()
			_, _ = routeInf.AddEventHandler(cache.ResourceEventHandlerFuncs{
				AddFunc:    func(obj any) { r.handleHTTPRoute(obj) },
				UpdateFunc: func(_, obj any) { r.handleHTTPRoute(obj) },
				DeleteFunc: func(obj any) {
					if u, ok := unwrapObject[*unstructured.Unstructured](obj); ok {
						r.remove("kubernetes", fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName()))
					}
				},
			})
			syncFuncs = append(syncFuncs, routeInf.HasSynced)
		}
	}

	factory.Start(ctx.Done())
	if dynFactory != nil {
		dynFactory.Start(ctx.Done())
	}

	go func() {
		if cache.WaitForCacheSync(ctx.Done(), syncFuncs...) {
			r.logger.Info("kubernetes informers synced")
			r.notify()
		}
	}()
	return nil
}

func (r *Registry) handleHTTPRoute(obj any) {
	u, ok := obj.(*unstructured.Unstructured)
	if !ok {
		return
	}
	id := fmt.Sprintf("httproute/%s/%s", u.GetNamespace(), u.GetName())
	app, include := ParseHTTPRoute(r.cfg.Server.AnnotationPrefix, u, r.cfg.K8sDiscoverKind("httproute"))
	r.upsert("kubernetes", id, app, include)
}

func (r *Registry) handleIngress(obj any) {
	ing, ok := obj.(*networkingv1.Ingress)
	if !ok {
		return
	}
	id := fmt.Sprintf("ingress/%s/%s", ing.Namespace, ing.Name)
	app, include := ParseIngress(r.cfg.Server.AnnotationPrefix, ing, r.cfg.K8sDiscoverKind("ingress"))
	r.upsert("kubernetes", id, app, include)
}

func (r *Registry) handleService(obj any) {
	svc, ok := obj.(*corev1.Service)
	if !ok {
		return
	}
	id := fmt.Sprintf("service/%s/%s", svc.Namespace, svc.Name)
	app, include := ParseService(r.cfg.Server.AnnotationPrefix, svc, r.cfg.K8sDiscoverKind("service"))
	r.upsert("kubernetes", id, app, include)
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
