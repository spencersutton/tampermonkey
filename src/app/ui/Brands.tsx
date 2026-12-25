import { batch } from '@preact/signals';
import type { ComponentChildren } from 'preact';

import { brandLabels } from '../../shared/brandRatings';
import { identityKey } from '../../shared/identity';
import { brandSearchQuery, googleSearchUrl, modelSearchQuery } from '../logic/brands';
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

export function CardBrandModel({ id }: { id: number }) {
  const brand = lotBrands.value.get(id);
  const model = lotModels.value.get(id);
  if (!brand && !model) {
    return null;
  }
  return (
    <div class="card-identity">
      <BrandModel brand={brand ?? null} model={model ?? null} />
    </div>
  );
}

/** Search the catalog by brand/model, with a separate link to Google. */
export function BrandModel({
  brand,
  model,
  brandAction,
}: {
  brand: string | null;
  model: string | null;
  brandAction?: ((brand: string) => ComponentChildren) | undefined;
}) {
  if (!brand && !model) {
    return null;
  }
  const sort = storedView.value.sort;
  const catalogLink = (text: string, search: string) => (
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
      {text}
    </a>
  );
  return (
    <BrandModelList
      brand={brand}
      model={model}
      brandLink={b => catalogLink(b, brandSearchQuery(b))}
      modelLink={m => catalogLink(m, modelSearchQuery(brand, m))}
      brandAction={brandAction}
    />
  );
}

/**
 * Brand and model as a definition list, each rendered by the given link, with a link to search
 * Google for them (after the model, or the brand when there is no model).
 */
export function BrandModelList({
  brand,
  model,
  brandLink,
  modelLink,
  brandAction,
}: {
  brand: string | null;
  model: string | null;
  brandLink: (brand: string) => ComponentChildren;
  modelLink: (model: string) => ComponentChildren;
  brandAction?: ((brand: string) => ComponentChildren) | undefined;
}) {
  if (!brand && !model) {
    return null;
  }
  const { query, href } = googleSearchUrl(brand, model);
  const key = brand ? identityKey(brand) : null;
  const score = key ? brandRatings.value.get(key) : undefined;
  const note = key ? brandNotes.value.get(key) : undefined;
  const label = score ? brandLabels[score] : 'Not rated';
  const googleLink = (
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
      {googleLink}
    </div>
  );
}
