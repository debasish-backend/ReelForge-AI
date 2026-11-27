import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import "./templates.css";
import { API_BASE, API_ORIGIN } from "../api-origin";
const BASE = API_BASE;
type Template = {
  slug: string;
  name: string;
  version: number;
  design: {
    tagline: string;
    background: string;
    accent: string;
    title: string;
    subtitle: string;
    animation: string;
    visualEffect: string;
  };
};
type Brand = {
  id: string;
  name: string;
  version: number;
  primaryColor: string;
  accentColor: string;
  fontAssetId: string | null;
  watermarkText: string | null;
  watermarkEnabled: boolean;
};
type Asset = {
  id: string;
  displayName: string;
  kind: string;
  thumbnailUrl: string | null;
};
async function read<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, init);
  const result = (await response.json()) as T & { message?: string };
  if (!response.ok)
    throw new Error(result.message ?? `Request failed (${response.status})`);
  return result;
}
const json = (value: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(value),
});

export function TemplateGallery({
  onOpenProject,
}: {
  onOpenProject: (id: string) => void;
}) {
  const client = useQueryClient();
  const templates = useQuery({
    queryKey: ["templates"],
    queryFn: () => read<Template[]>("/templates"),
  });
  const brands = useQuery({
    queryKey: ["brand-profiles"],
    queryFn: () => read<Brand[]>("/brand-profiles"),
  });
  const assets = useQuery({
    queryKey: ["template-assets"],
    queryFn: () => read<{ items: Asset[] }>("/assets?page=1&pageSize=100"),
  });
  const [chosen, setChosen] = useState<Template | null>(null);
  const [title, setTitle] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [projectName, setProjectName] = useState("");
  const [visualAssetId, setVisualAssetId] = useState("");
  const [brandId, setBrandId] = useState("");
  const [brandName, setBrandName] = useState("");
  const [primaryColor, setPrimaryColor] = useState("#ffffff");
  const [accentColor, setAccentColor] = useState("#e7bd9a");
  const [watermarkText, setWatermarkText] = useState("");
  const [watermarkEnabled, setWatermarkEnabled] = useState(false);
  const [fontAssetId, setFontAssetId] = useState("");
  const [editingBrandId, setEditingBrandId] = useState<string | null>(null);
  const instantiate = useMutation({
    mutationFn: () =>
      read<{ id: string }>(
        `/templates/${chosen!.slug}/instantiate`,
        json({
          name: projectName,
          title,
          subtitle,
          visualAssetId: visualAssetId || null,
          brandProfileId: brandId || null,
          templateVersion: chosen!.version,
        }),
      ),
    onSuccess: async (project) => {
      await client.invalidateQueries({ queryKey: ["projects"] });
      onOpenProject(project.id);
    },
  });
  const saveBrand = useMutation({
    mutationFn: () =>
      read<Brand>(
        editingBrandId
          ? `/brand-profiles/${editingBrandId}`
          : "/brand-profiles",
        json(
          {
            name: brandName,
            primaryColor,
            accentColor,
            watermarkText: watermarkText || null,
            watermarkEnabled,
            fontAssetId: fontAssetId || null,
          },
          editingBrandId ? "PATCH" : "POST",
        ),
      ),
    onSuccess: async (brand) => {
      await client.invalidateQueries({ queryKey: ["brand-profiles"] });
      setBrandId(brand.id);
      setEditingBrandId(brand.id);
    },
  });
  const selectedBrand = brands.data?.find((brand) => brand.id === brandId);
  const selectedAsset = assets.data?.items.find(
    (asset) => asset.id === visualAssetId,
  );
  return (
    <section
      className="library-section template-section"
      aria-labelledby="template-heading"
    >
      <div className="section-heading">
        <div>
          <h2 id="template-heading">Cinematic templates</h2>
          <p>
            Six original designs. Add your own licensed media or use the
            generated background.
          </p>
        </div>
      </div>
      {templates.error && (
        <p role="alert" className="form-error">
          {templates.error.message}
        </p>
      )}
      <div className="template-grid">
        {templates.data?.map((template) => (
          <button
            key={template.slug}
            className="template-card"
            aria-pressed={chosen?.slug === template.slug}
            onClick={() => {
              setChosen(template);
              setProjectName(template.name);
              setTitle(template.design.title);
              setSubtitle(template.design.subtitle);
            }}
          >
            <span
              className="template-mini"
              style={{
                background: `radial-gradient(circle at 50% 30%, ${template.design.accent}55, transparent 65%), ${template.design.background}`,
                color: template.design.accent,
              }}
            >
              <b>{template.design.title}</b>
              <small>{template.design.subtitle}</small>
            </span>
            <strong>{template.name}</strong>
            <small>
              {template.design.tagline} · v{template.version}
            </small>
          </button>
        ))}
      </div>
      {chosen && (
        <div className="template-workbench">
          <form
            className="template-form"
            onSubmit={(event) => {
              event.preventDefault();
              instantiate.mutate();
            }}
          >
            <h3>Use {chosen.name}</h3>
            <label>
              Project name
              <input
                required
                maxLength={100}
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
              />
            </label>
            <label>
              Headline
              <input
                required
                maxLength={120}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label>
              Second line
              <input
                required
                maxLength={160}
                value={subtitle}
                onChange={(event) => setSubtitle(event.target.value)}
              />
            </label>
            <label>
              Your visual
              <select
                value={visualAssetId}
                onChange={(event) => setVisualAssetId(event.target.value)}
              >
                <option value="">Generated solid background</option>
                {assets.data?.items
                  .filter(
                    (asset) => asset.kind === "image" || asset.kind === "video",
                  )
                  .map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.displayName}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Brand profile
              <select
                value={brandId}
                onChange={(event) => setBrandId(event.target.value)}
              >
                <option value="">Template colors</option>
                {brands.data?.map((brand) => (
                  <option key={brand.id} value={brand.id}>
                    {brand.name} · v{brand.version}
                  </option>
                ))}
              </select>
            </label>
            <button className="primary" disabled={instantiate.isPending}>
              {instantiate.isPending
                ? "Creating…"
                : "Create project from template"}
            </button>
            {instantiate.error && (
              <p role="alert" className="form-error">
                {instantiate.error.message}
              </p>
            )}
          </form>
          <div
            className="template-live-preview"
            aria-label={`${chosen.name} template preview`}
            style={{
              background: selectedAsset?.thumbnailUrl
                ? `linear-gradient(#0005, #0009), url(${API_ORIGIN}${selectedAsset.thumbnailUrl}) center/cover`
                : chosen.design.background,
            }}
          >
            <span
              className="template-preview-title"
              style={{ color: selectedBrand?.primaryColor ?? "#ffffff" }}
            >
              {title}
            </span>
            <span
              className="template-preview-subtitle"
              style={{
                color: selectedBrand?.accentColor ?? chosen.design.accent,
              }}
            >
              {subtitle}
            </span>
            {selectedBrand?.watermarkEnabled && selectedBrand.watermarkText && (
              <small>{selectedBrand.watermarkText}</small>
            )}
            <em>Layout preview · final effects render in FFmpeg</em>
          </div>
        </div>
      )}
      <details className="brand-panel">
        <summary>Brand profiles</summary>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            saveBrand.mutate();
          }}
        >
          <label>
            Edit profile
            <select
              value={editingBrandId ?? ""}
              onChange={(event) => {
                const brand = brands.data?.find(
                  (item) => item.id === event.target.value,
                );
                setEditingBrandId(brand?.id ?? null);
                setBrandName(brand?.name ?? "");
                setPrimaryColor(brand?.primaryColor ?? "#ffffff");
                setAccentColor(brand?.accentColor ?? "#e7bd9a");
                setWatermarkText(brand?.watermarkText ?? "");
                setWatermarkEnabled(brand?.watermarkEnabled ?? false);
                setFontAssetId(brand?.fontAssetId ?? "");
              }}
            >
              <option value="">New profile</option>
              {brands.data?.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.name} · v{brand.version}
                </option>
              ))}
            </select>
          </label>
          <label>
            Name
            <input
              required
              maxLength={100}
              value={brandName}
              onChange={(event) => setBrandName(event.target.value)}
            />
          </label>
          <label>
            Text color
            <input
              type="color"
              value={primaryColor}
              onChange={(event) => setPrimaryColor(event.target.value)}
            />
          </label>
          <label>
            Accent color
            <input
              type="color"
              value={accentColor}
              onChange={(event) => setAccentColor(event.target.value)}
            />
          </label>
          <label>
            Typeface
            <select
              value={fontAssetId}
              onChange={(event) => setFontAssetId(event.target.value)}
            >
              <option value="">Noto Sans default</option>
              {assets.data?.items
                .filter((asset) => asset.kind === "font")
                .map((asset) => (
                  <option key={asset.id} value={asset.id}>
                    {asset.displayName}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Watermark text
            <input
              maxLength={80}
              value={watermarkText}
              onChange={(event) => setWatermarkText(event.target.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={watermarkEnabled}
              onChange={(event) => setWatermarkEnabled(event.target.checked)}
            />{" "}
            Show watermark
          </label>
          <button className="secondary" disabled={saveBrand.isPending}>
            {editingBrandId
              ? "Save new profile version"
              : "Create brand profile"}
          </button>
          {saveBrand.error && (
            <p role="alert" className="form-error">
              {saveBrand.error.message}
            </p>
          )}
        </form>
      </details>
    </section>
  );
}
