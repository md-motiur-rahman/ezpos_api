/**
 * The only units a stock item can be counted in. Each maps to the unit a
 * recipe measures it in (the smallest unit of its kind) and the factor that
 * turns one recipe unit into stock units: a recipe's 200 g of chicken
 * counted in kg takes 200 * 0.001 = 0.2 kg off the stock.
 */
export const INVENTORY_UNITS = Object.freeze(['kg', 'g', 'l', 'ml', 'pcs']);

const RECIPE_UNITS = Object.freeze({
  kg: { unit: 'g', factor: 0.001 },
  g: { unit: 'g', factor: 1 },
  l: { unit: 'ml', factor: 0.001 },
  ml: { unit: 'ml', factor: 1 },
  pcs: { unit: 'pcs', factor: 1 },
});

/**
 * Stock created before units were fixed may still carry another unit
 * ('box', 'each'). Those keep working: the recipe uses the same unit, 1:1.
 */
export function recipeUnitFor(stockUnit) {
  return RECIPE_UNITS[stockUnit] ?? { unit: stockUnit, factor: 1 };
}
