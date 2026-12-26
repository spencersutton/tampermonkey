import { batch } from '@preact/signals';
import type { ComponentChildren } from 'preact';

import { brandLabels } from '../../shared/brandRatings';
import { identityKey } from '../../shared/identity';
import { googleSearchUrl, modelSearchQuery } from '../logic/brands';
import { navToUrl } from '../logic/history';
import { brandKey } from '../logic/lotDetails';
import { DEFAULT_VIEW } from '../logic/viewState';
import { brandNotes, brandRatings, lotBrands, lotModels } from '../server/catalog';
import { openHandler } from './dom';
import { Icon } from './icons';
import {
  filteredOnly,
  filteredRuleId,
  highlight,
  openId,
  setView,
  sidebarOpen,
  storedView,
} from './state';

export function CardBrandModel({ id, title }: { id: number; title?: string | null | undefined }) {
  const brand = lotBrands.value.get(id);
  const model = lotModels.value.get(id);
  if (!brand && !model) {
    return null;
  }
  return (
    <div class="card-identity">
      <BrandModel
        brand={brand ?? null}
        model={model ?? null}
        {...(title != null ? { title } : {})}
      />
    </div>
  );
}

/** Filter the catalog by brand or search by model, with a separate link to Google. */
export function BrandModel({
  brand,
  model,
  title,
  brandAction,
}: {
  brand: string | null;
  model: string | null;
  title?: string | null | undefined;
  brandAction?: ((brand: string) => ComponentChildren) | undefined;
}) {
  if (!brand && !model && !title?.trim()) {
    return null;
  }
  const view = storedView.value;
  const sort = view.sort;
  const brandLink = (b: string) => {
    const brands = [brandKey(b)];
    const href = navToUrl(
      {
        view: { ...view, brands },
        page: 1,
        openId: null,
        closed: null,
        filteredOnly: filteredOnly.value,
        filteredRuleId: filteredRuleId.value,
      },
      '',
    );
    return (
      <a
        href={href}
        title={`Filter by brand: ${b}`}
        onClick={openHandler(() => {
          batch(() => {
            setView({ brands });
            openId.value = null;
            sidebarOpen.value = false;
          });
          window.scrollTo(0, 0);
        })}
      >
        {b}
      </a>
    );
  };
  const modelLink = (m: string) => {
    const search = modelSearchQuery(brand, m);
    return (
      <a
        href={`?${new URLSearchParams({ search, sort })}`}
        title={`Search catalog for ${search}`}
        onClick={openHandler(() => {
          batch(() => {
            setView({ ...DEFAULT_VIEW, sort, search });
            openId.value = null;
            filteredOnly.value = false;
            filteredRuleId.value = null;
            highlight.value = null;
            sidebarOpen.value = false;
          });
          window.scrollTo(0, 0);
        })}
      >
        {m}
      </a>
    );
  };
  return (
    <BrandModelList
      brand={brand}
      model={model}
      title={title}
      brandLink={brandLink}
      modelLink={modelLink}
      brandAction={brandAction}
    />
  );
}

/**
 * Brand and model as a definition list, each rendered by the given link, with a link to search
 * Google for brand + model (or the lot title when either is missing).
 */
export function BrandModelList({
  brand,
  model,
  title,
  brandLink,
  modelLink,
  brandAction,
}: {
  brand: string | null;
  model: string | null;
  title?: string | null | undefined;
  brandLink: (brand: string) => ComponentChildren;
  modelLink: (model: string) => ComponentChildren;
  brandAction?: ((brand: string) => ComponentChildren) | undefined;
}) {
  const { query, href } = googleSearchUrl(brand, model, title);
  if (!brand && !model && !query) {
    return null;
  }
  const key = brand ? identityKey(brand) : null;
  const score = key ? brandRatings.value.get(key) : undefined;
  const note = key ? brandNotes.value.get(key) : undefined;
  const label = score ? brandLabels[score] : 'Not rated';
  const googleLink = query && (
    <a
      class="brand-google"
      href={href}
      target="_blank"
      rel="noopener"
      title={`Search Google for “${query}”`}
      aria-label={`Search Google for “${query}”`}
    >
      <Icon name="google" size={14} />
    </a>
  );
  return (
    <div class="brand-model-row">
      {(brand || model) && (
        <dl class="brand-model">
          {brand && (
            <div>
              <dt>Brand</dt>
              <dd>
                {brandLink(brand)}
                {!/^(?:n\/?a|unknown|mixed)$/i.test(brand.trim()) && (
                  <>
                    {' '}
                    <a
                      class="brand-rating"
                      href={`/brands?${new URLSearchParams({ brand })}`}
                      target="_blank"
                      rel="noopener"
                      aria-label={`Edit ${brand} · ${label} (opens in a new tab)`}
                      data-score={score}
                      title={
                        note ??
                        `Edit ${brand}. Brand reputation: ${label}. Subjective estimate, not a product review.`
                      }
                    >
                      {score ? `${score}/5` : 'N/A'}
                    </a>
                  </>
                )}
                {brandAction && <> {brandAction(brand)}</>}
              </dd>
            </div>
          )}
          {model && (
            <div>
              <dt>Model</dt>
              <dd>{modelLink(model)}</dd>
            </div>
          )}
        </dl>
      )}
      {googleLink}
    </div>
  );
}
