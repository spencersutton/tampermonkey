import { batch } from '@preact/signals';
import type { ComponentChildren } from 'preact';

import { brandLabels } from '../../shared/brandRatings';
import { identityKey } from '../../shared/identity';
import { brandSearchQuery, googleSearchUrl, modelSearchQuery } from '../logic/brands';
import { DEFAULT_VIEW } from '../logic/viewState';
import { brandRatings, lotBrands, lotModels } from '../server/catalog';
import { openHandler } from './dom';
import { Icon } from './icons';
import {
  filteredOnly,
  filteredPattern,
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
  editBrand = false,
}: {
  brand: string | null;
  model: string | null;
  editBrand?: boolean;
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
          filteredPattern.value = null;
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
      editBrand={editBrand}
      brand={brand}
      model={model}
      brandLink={b => catalogLink(b, brandSearchQuery(b))}
      modelLink={m => catalogLink(m, modelSearchQuery(brand, m))}
    />
  );
}

/**
 * Brand and model as a definition list, each rendered by the given link, with a link to search
 * Google for them (after the model, or the brand when there is no model).
 */
export function BrandModelList({
  editBrand = false,
  brand,
  model,
  brandLink,
  modelLink,
}: {
  brand: string | null;
  model: string | null;
  brandLink: (brand: string) => ComponentChildren;
  editBrand?: boolean;
  modelLink: (model: string) => ComponentChildren;
}) {
  if (!brand && !model) {
    return null;
  }
  const { query, href } = googleSearchUrl(brand, model);
  const score = brand ? brandRatings.value.get(identityKey(brand)) : undefined;
  const label = score ? brandLabels[score] : 'Not rated';
  const Pill = editBrand ? 'a' : 'span';
  const googleLink = (
    <a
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
    <dl class="brand-model">
      {brand && (
        <div>
          <dt>Brand</dt>
          <dd>
            {brandLink(brand)}{' '}
            {!/^(?:n\/?a|unknown|mixed)$/i.test(brand.trim()) && (
              <Pill
                class="brand-rating"
                href={editBrand ? `/brands?${new URLSearchParams({ brand })}` : undefined}
                aria-label={editBrand ? `Edit ${brand} · ${label}` : undefined}
                data-score={score}
                title={`${editBrand ? `Edit ${brand}. ` : ''}Brand reputation: ${label}. Subjective estimate, not a product review.`}
              >
                {score ? `${score}/5` : 'N/A'}
                <span> · {label}</span>
              </Pill>
            )}{' '}
            {!model && googleLink}
          </dd>
        </div>
      )}
      {model && (
        <div>
          <dt>Model</dt>
          <dd>
            {modelLink(model)} {googleLink}
          </dd>
        </div>
      )}
    </dl>
  );
}
