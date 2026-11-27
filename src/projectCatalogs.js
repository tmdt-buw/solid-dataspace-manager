import { REGISTRY_PRESETS } from "./solidCatalog";

const normalize = value => (value || "").replace(/\/+$/, "");
const projectHosts = {
  "stadt-wuppertal": "solid-dataspace-stadt-wuppertal.tmdt.info",
  dace: "solid-dataspace-dace.tmdt.info",
  timberconnect: "solid-dataspace-timberconnect.tmdt.info",
};

export function projectCatalogs(previous = []) {
  const presets = REGISTRY_PRESETS.map(project => ({
    ...project, url: normalize(project.url),
    label: project.id === "stadt-wuppertal" && project.label === "Gesundes Tal" ? "Stadt Wuppertal" : project.label,
  }));
  for (const url of previous.map(normalize)) {
    if (url && !presets.some(p => p.url === url)) presets.push({id: url, label: url, url});
  }
  return presets;
}

export function currentProjectCatalog() {
  const configured = window.__APP_CONFIG__?.catalog?.defaultRegistry ?? window._env_?.CATALOG_DEFAULT_REGISTRY;
  const projects = projectCatalogs(configured ? [configured] : []);
  return configured ? projects.find(p => p.url === normalize(configured)) :
    projects.find(p => p.id === window.__APP_CONFIG__?.dataspaceId);
}

export function catalogLink(project) {
  if (currentProjectCatalog()?.url === project.url) return "/catalog/";
  if (project.catalogUrl) {
    try {
      const url = new URL(project.catalogUrl);
      if (url.protocol === "https:" && !url.username && !url.password) return url.href;
    } catch { /* No external catalog configured. */ }
  }
  const host = Object.hasOwn(projectHosts,project.id) && projectHosts[project.id];
  return host ? "https://" + host + "/catalog/" : "";
}
