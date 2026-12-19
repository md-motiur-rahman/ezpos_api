import { AppError } from '../../utils/AppError.js';
import * as repo from './stockIngredient.repository.js';
import { recipeUnitFor } from './units.js';

/**
 * Stock items ARE the recipe ingredients.
 *
 * Recipes, the deduction engine (saleDeduction.service.js) and allergens all
 * still work through `ingredients` + `ingredient_inventory_links`, untouched.
 * What changed is that nobody manages those by hand any more: every stock item
 * owns a company-level ingredient (same name, measured in the stock's recipe
 * unit - g for kg/g, ml for l/ml, pcs) plus this shop's link to it, with the
 * conversion factor implied by the units. So "Chicken, kg" gives recipes a
 * "Chicken" measured in g, and selling a dish with 200 g of it takes 0.2 kg off.
 *
 * Shops stay separate: the ingredient is shared by NAME, the link is per shop.
 * A dish using "Chicken" draws down whichever shop sold it's own "Chicken"
 * stock; a shop with no "Chicken" stock skips it, as unlinked ingredients
 * always have.
 */

function duplicateNameError(name) {
  return new AppError(`A stock item called "${name}" already exists in this shop`, 409);
}

/**
 * Call after the stock item is created, renamed or re-united, in the same
 * transaction. `allergens` is undefined when the caller didn't send any,
 * which leaves whatever the ingredient already has.
 *
 * `unitChanged: false` (a rename) keeps the link's existing factor: stock
 * linked by hand before this existed can carry a factor the units don't
 * imply (a 25 kg sack counted 'each' against flour in g = 0.00004), and a
 * rename must not reset it to 1.
 */
export async function syncStockIngredient(db, { item, companyId, allergens, unitChanged = true }) {
  const { unit, factor } = recipeUnitFor(item.unit);
  const current = await repo.findLinkedIngredientForItem(db, item.id);
  let target = await repo.findIngredientByNameAndUnit(db, companyId, item.name, current && !unitChanged ? current.unit : unit);

  // Same ingredient as before (e.g. kg -> g): only the factor can have moved.
  if (current && target && current.id === target.id) {
    if (unitChanged) {
      await repo.setLinkFactor(db, current.id, item.id, factor);
    }
    if (allergens !== undefined) {
      await repo.updateIngredient(db, current.id, { allergens });
    }
    return;
  }

  // Renamed / re-united, and no ingredient by the new name yet. If nothing
  // else uses the old one, edit it in place so the recipes using it follow.
  if (current && !target && (await repo.countOtherLinks(db, current.id, item.id)) === 0) {
    if (!unitChanged) {
      await repo.updateIngredient(db, current.id, { name: item.name, allergens });
      return;
    }
    if (current.unit !== unit && (await repo.isUsedInAnyRecipe(db, current.id))) {
      throw new AppError(
        `${current.name} is used in recipes measured in ${current.unit}, so its unit can't change to ${item.unit}. Add a new stock item instead.`,
        409
      );
    }
    await repo.updateIngredient(db, current.id, { name: item.name, unit, allergens });
    await repo.setLinkFactor(db, current.id, item.id, factor);
    return;
  }

  if (target) {
    const clash = await repo.findOtherItemLinkedInShop(db, item.shop_id, target.id, item.id);
    if (clash) {
      throw duplicateNameError(clash.name);
    }
    if (allergens !== undefined) {
      await repo.updateIngredient(db, target.id, { allergens });
    }
  } else {
    target = await repo.createIngredient(db, companyId, {
      name: item.name,
      unit: current && !unitChanged ? current.unit : unit,
      allergens: allergens ?? current?.allergens,
    });
  }

  if (current) {
    await unlinkItem(db, item.id);
  }
  const keptFactor = current && !unitChanged ? Number(current.conversion_factor) : factor;
  await repo.insertLink(db, item.shop_id, target.id, item.id, keptFactor);
}

/** An allergen-only edit: touches nothing but the allergens. */
export async function setStockAllergens(db, { item, companyId, allergens }) {
  const current = await repo.findLinkedIngredientForItem(db, item.id);
  if (current) {
    await repo.updateIngredient(db, current.id, { allergens });
  } else {
    await syncStockIngredient(db, { item, companyId, allergens });
  }
}

/**
 * Removes the stock item's links (on delete, or before relinking). An
 * ingredient left with no stock anywhere and in no recipe is retired, so it
 * stops showing up in the recipe picker; one still in a recipe is kept, since
 * the recipe row needs it.
 */
export async function unlinkItem(db, inventoryItemId) {
  const ingredientIds = await repo.deleteLinksForItem(db, inventoryItemId);
  for (const id of ingredientIds) {
    const stillStocked = (await repo.countOtherLinks(db, id, inventoryItemId)) > 0;
    if (!stillStocked && !(await repo.isUsedInAnyRecipe(db, id))) {
      await repo.retireIngredient(db, id);
    }
  }
}

/** Adds `ingredientId` and `allergens` to inventory item responses. */
export async function withIngredientFields(db, responses) {
  if (responses.length === 0) {
    return responses;
  }
  const byItem = await repo.findIngredientsForItems(db, responses.map((r) => r.id));
  return responses.map((r) => ({
    ...r,
    ingredientId: byItem.get(r.id)?.ingredientId ?? null,
    allergens: byItem.get(r.id)?.allergens ?? [],
  }));
}
