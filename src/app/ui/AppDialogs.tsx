import { compileFilter, normFilterValue } from '../../shared/filters';
import { collator } from '../../shared/sortKey';
import { sameItemListings } from '../logic/grouping';
import {
  cachedMetadata,
  getBrandRatingRows,
  getLot,
  lotBrands,
  lotModels,
  lots,
} from '../server/catalog';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { setLotInfo } from '../server/source';
import { BidConfirm } from './BidConfirm';
import { CategoryEditor } from './CategoryEditor';
import { Dialog } from './Dialog';
import { FiltersModal } from './FiltersModal';
import { closeLot } from './history';
import { ItemTypeEditor } from './ItemType';
import { LotInfoEditor } from './LotInfoEditor';
import { LotModal } from './LotModal';
import {
  catalogFilterIndex,
  catalogSiteLabels,
  exclusionRules,
  gridView,
  modal,
  modalActions,
  openId,
  openLotAtIndex,
  openLots,
  pickupName,
  rowOf,
  searchDetails,
  storedView,
  type BrandModelHideResult,
} from './state';
import { TypeCategory } from './TypeCategory';

/** The catalog's popups: the open lot, bid confirmation, editors and the shortcut guide. */
export function AppDialogs() {
  const curOpenId = openId.value;
  const curModal = modal.value;
  const allRows = gridView.value.rows;
  const pickup = pickupName.value;
  const now30 = clock(EVERY_30_SECONDS);
  const openLotObj = curOpenId != null ? getLot(curOpenId) : undefined;
  const bidLot = curModal?.kind === 'bid' ? getLot(curModal.req.lotId) : undefined;
  const openIndex = openLotObj ? allRows.findIndex(r => r.lot.id === openLotObj.id) : -1;
  const openAdjacent = (index: number) => {
    const target = allRows[index];
    if (target) {
      openLotAtIndex(target.lot.id, index);
    }
  };
  const onPrev = openIndex > 0 ? () => openAdjacent(openIndex - 1) : undefined;
  const onNext =
    openIndex >= 0 && openIndex < allRows.length - 1
      ? () => openAdjacent(openIndex + 1)
      : undefined;
  const onAfterHideType =
    openIndex >= 0
      ? (type: string) => {
          const needle = type.trim().toLowerCase();
          const keep = (i: number) => allRows[i]!.lot.itemType?.trim().toLowerCase() !== needle;
          let nextIdx = -1;
          for (let i = openIndex + 1; i < allRows.length; i++) {
            if (keep(i)) {
              nextIdx = i;
              break;
            }
          }
          if (nextIdx < 0) {
            for (let i = openIndex - 1; i >= 0; i--) {
              if (keep(i)) {
                nextIdx = i;
                break;
              }
            }
          }
          if (nextIdx >= 0) {
            openAdjacent(nextIdx);
          } else {
            closeLot();
          }
        }
      : undefined;
  const onAfterHideBrandModel =
    openIndex >= 0
      ? (result: BrandModelHideResult) => {
          let keep: (i: number) => boolean;
          if (result.kind === 'brandModel') {
            const brandKey = normFilterValue(result.brand);
            const modelKey = normFilterValue(result.model);
            keep = (i: number) => {
              const target = allRows[i]!.lot;
              const meta = cachedMetadata(target.id);
              const b = meta
                ? meta.brand
                : ((lotBrands.value.has(target.id)
                    ? lotBrands.value.get(target.id)
                    : target.brand) ?? null);
              const m = meta
                ? meta.model
                : ((lotModels.value.has(target.id)
                    ? lotModels.value.get(target.id)
                    : target.model) ?? null);
              return normFilterValue(b) !== brandKey || normFilterValue(m) !== modelKey;
            };
          } else {
            const re = compileFilter(result.pattern);
            keep = (i: number) => !re?.test(allRows[i]!.lot.title);
          }
          let nextIdx = -1;
          for (let i = openIndex + 1; i < allRows.length; i++) {
            if (keep(i)) {
              nextIdx = i;
              break;
            }
          }
          if (nextIdx < 0) {
            for (let i = openIndex - 1; i >= 0; i--) {
              if (keep(i)) {
                nextIdx = i;
                break;
              }
            }
          }
          if (nextIdx >= 0) {
            openAdjacent(nextIdx);
          } else {
            closeLot();
          }
        }
      : undefined;
  const position =
    openIndex >= 0 && allRows.length > 1 ? { index: openIndex, total: allRows.length } : undefined;
  const sameItemGroup = openLotObj
    ? sameItemListings(
        openLotObj,
        lots.value.values(),
        pickup,
        exclusionRules.value,
        now30,
        searchDetails.value,
      )
    : undefined;

  return (
    <>
      {openLotObj && (
        <LotModal
          row={rowOf(openLotObj)}
          onClose={closeLot}
          group={sameItemGroup}
          onPrev={onPrev}
          onNext={onNext}
          onAfterHideType={onAfterHideType}
          onAfterHideBrandModel={onAfterHideBrandModel}
          position={position}
        />
      )}
      {curModal?.kind === 'bid' && bidLot && (
        <BidConfirm
          key={`${curModal.req.lotId}:${curModal.req.type}:${curModal.req.amount}`}
          req={curModal.req}
          row={rowOf(bidLot)}
          pickup={pickup}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'categories' && (
        <CategoryEditor
          lots={openLots.value}
          visibleCategories={storedView.value.categories}
          initialCategory={curModal.category}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'filters' && (
        <FiltersModal
          openLots={openLots.value}
          siteLabels={catalogSiteLabels.value}
          filterIndex={catalogFilterIndex.value}
          matchCounts={gridView.value.matchCounts}
          matchedTotal={gridView.value.matchedTotal}
          initialRuleId={curModal.ruleId}
          createNew={curModal.createNew}
          initialLot={curModal.lot}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'typeCategory' && (
        <TypeCategory
          lot={curModal.lot}
          lots={openLots.value}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'itemType' && (
        <ItemTypeEditor
          key={curModal.lot.id}
          lot={getLot(curModal.lot.id) ?? curModal.lot}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'lotInfo' &&
        (() => {
          const target = getLot(curModal.lot.id) ?? curModal.lot;
          const meta = cachedMetadata(target.id);
          const brand =
            meta?.brand ??
            (lotBrands.value.has(target.id) ? lotBrands.value.get(target.id) : target.brand) ??
            null;
          const model =
            meta?.model ??
            (lotModels.value.has(target.id) ? lotModels.value.get(target.id) : target.model) ??
            null;
          const suggestions = [
            ...Iterator.from(lotBrands.value.values()).filter((b): b is string => Boolean(b)),
            ...getBrandRatingRows().map(r => r.name),
          ]
            .toUnique()
            .toSorted(collator.compare);
          return (
            <LotInfoEditor
              key={target.id}
              title={target.title}
              brand={brand}
              model={model}
              brandSuggestions={suggestions}
              onSave={(title, nextBrand, nextModel) =>
                setLotInfo(target.id, title, nextBrand, nextModel)
              }
              onClose={() => modalActions.close(curModal)}
            />
          );
        })()}
      {curModal?.kind === 'shortcuts' && (
        <Dialog onClose={() => modalActions.close(curModal)} aria-labelledby="shortcuts-title">
          <div class="confirm" tabIndex={-1}>
            <h2 id="shortcuts-title">Keyboard shortcuts</h2>
            <div class="confirm-body">
              <h3>Catalog</h3>
              <dl class="shortcut-guide">
                <dt>
                  <kbd>/</kbd>
                </dt>
                <dd>Jump to the search box (outside text fields)</dd>
                <dt>
                  <kbd>j</kbd> / <kbd>k</kbd>
                </dt>
                <dd>Focus next / previous lot card (Enter opens)</dd>
                <dt>
                  <kbd>Alt+Shift+F</kbd>
                </dt>
                <dd>Toggle “Apply filters”</dd>
                <dt>
                  <kbd>Alt+Shift+R</kbd>
                </dt>
                <dd>Toggle “Remove filtered lots”</dd>
                <dt>
                  <kbd>Alt+Shift+V</kbd>
                </dt>
                <dd>Toggle “View filtered lots”</dd>
                <dt>
                  <kbd>Alt+Shift+S</kbd>
                </dt>
                <dd>Show / hide matching filtered lots</dd>
                <dt>
                  <kbd>Alt+Shift+X</kbd>
                </dt>
                <dd>Clear all filters</dd>
                <dt>
                  <kbd>Alt+Shift+E</kbd>
                </dt>
                <dd>Expand all categories</dd>
                <dt>
                  <kbd>Alt+Shift+C</kbd>
                </dt>
                <dd>Collapse all categories</dd>
                <dt>
                  <kbd>?</kbd> (Shift+/)
                </dt>
                <dd>Show this guide (outside text fields)</dd>
              </dl>
              <h3>Lot popup</h3>
              <dl class="shortcut-guide">
                <dt>
                  <kbd>←</kbd> / <kbd>→</kbd>
                </dt>
                <dd>Previous / next lot</dd>
                <dt>
                  <kbd>Shift+←</kbd> / <kbd>Shift+→</kbd>
                </dt>
                <dd>Previous / next image</dd>
                <dt>
                  <kbd>j</kbd> / <kbd>k</kbd>
                </dt>
                <dd>Next / previous lot</dd>
                <dt>
                  <kbd>w</kbd>
                </dt>
                <dd>Watch / unwatch lot</dd>
                <dt>
                  <kbd>h</kbd>
                </dt>
                <dd>Hide lot and advance / unhide lot</dd>
                <dt>
                  <kbd>m</kbd>
                </dt>
                <dd>Filter brand + model (or exact title) and advance / remove filter</dd>
                <dt>
                  <kbd>f</kbd>
                </dt>
                <dd>Create filter from lot</dd>
                <dt>
                  <kbd>x</kbd> / <kbd>Shift+X</kbd>
                </dt>
                <dd>Filter item type and advance (Shift: this view only)</dd>
                <dt>
                  <kbd>b</kbd>
                </dt>
                <dd>Focus max bid input</dd>
                <dt>
                  <kbd>e</kbd>
                </dt>
                <dd>Edit brand, model &amp; title</dd>
                <dt>
                  <kbd>t</kbd>
                </dt>
                <dd>Edit item type</dd>
                <dt>
                  <kbd>c</kbd>
                </dt>
                <dd>Make a category from the item type</dd>
                <dt>
                  <kbd>a</kbd>
                </dt>
                <dd>Add attribute</dd>
                <dt>
                  <kbd>o</kbd>
                </dt>
                <dd>Open lot on Triangle Liquidators</dd>
                <dt>
                  <kbd>Esc</kbd>
                </dt>
                <dd>Close the current popup</dd>
              </dl>
              <p class="muted small">
                On Mac, use Option instead of Alt. Catalog shortcuts are inactive while a popup is
                open.
              </p>
            </div>
            <div class="confirm-actions">
              <button type="button" class="btn" onClick={() => modalActions.close(curModal)}>
                Close
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
