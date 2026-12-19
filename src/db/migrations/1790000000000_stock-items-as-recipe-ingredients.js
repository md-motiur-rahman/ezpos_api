export const shorthands = undefined;

/**
 * Stock items become the recipe ingredients (inventory/stockIngredient.service.js).
 *
 * 1. Stock is counted to 3 decimal places (was 2): a recipe's 5 g taken from
 *    stock counted in kg is 0.005 kg, which 2dp stored as 0.01 or 0.00.
 * 2. Existing units that are one of the fixed set, typed in another case
 *    ('KG', 'L'), are normalised. Anything else ('box') is left alone and
 *    keeps working 1:1.
 * 3. Every live stock item with no ingredient link yet gets one: the
 *    company's ingredient of the same name in the stock's recipe unit
 *    (created if missing), linked with the factor the units imply. Items that
 *    were already linked by hand keep exactly what they had.
 */
const RECIPE_UNIT_SQL = `CASE ii.unit WHEN 'kg' THEN 'g' WHEN 'l' THEN 'ml' ELSE ii.unit END`;
const FACTOR_SQL = `CASE ii.unit WHEN 'kg' THEN 0.001 WHEN 'l' THEN 0.001 ELSE 1 END`;

const UNLINKED_ITEMS = `
  SELECT ii.id, ii.shop_id, s.company_id, ii.name, ii.created_at,
         ${RECIPE_UNIT_SQL} AS recipe_unit, ${FACTOR_SQL} AS factor
  FROM inventory_items ii
  JOIN shops s ON s.id = ii.shop_id
  WHERE ii.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM ingredient_inventory_links l WHERE l.inventory_item_id = ii.id)`;

const MATCHING_INGREDIENT = `
  SELECT i.id FROM ingredients i
  WHERE i.company_id = u.company_id AND lower(i.name) = lower(u.name)
    AND i.unit = u.recipe_unit AND i.deleted_at IS NULL
  ORDER BY i.created_at LIMIT 1`;

export const up = (pgm) => {
  pgm.alterColumn('inventory_items', 'quantity_on_hand', { type: 'numeric(12,3)' });
  pgm.alterColumn('inventory_items', 'low_stock_threshold', { type: 'numeric(12,3)' });

  pgm.sql(`
    UPDATE inventory_items SET unit = lower(trim(unit))
    WHERE lower(trim(unit)) IN ('kg', 'g', 'l', 'ml', 'pcs') AND unit <> lower(trim(unit))`);

  // One ingredient per (company, name ignoring case, recipe unit).
  pgm.sql(`
    INSERT INTO ingredients (company_id, name, unit)
    SELECT DISTINCT ON (u.company_id, lower(u.name), u.recipe_unit) u.company_id, u.name, u.recipe_unit
    FROM (${UNLINKED_ITEMS}) u
    WHERE NOT EXISTS (${MATCHING_INGREDIENT})
    ORDER BY u.company_id, lower(u.name), u.recipe_unit, u.created_at`);

  // A shop holding two stock items with the same name links the older one;
  // the link is unique per (shop, ingredient).
  pgm.sql(`
    INSERT INTO ingredient_inventory_links (shop_id, ingredient_id, inventory_item_id, conversion_factor)
    SELECT DISTINCT ON (u.shop_id, m.id) u.shop_id, m.id, u.id, u.factor
    FROM (${UNLINKED_ITEMS}) u
    CROSS JOIN LATERAL (${MATCHING_INGREDIENT}) m
    ORDER BY u.shop_id, m.id, u.created_at
    ON CONFLICT (shop_id, ingredient_id) DO NOTHING`);
};

// Restores 2dp only. The ingredients and links created above are left in
// place: they are valid data, and recipes may already point at them.
export const down = (pgm) => {
  pgm.alterColumn('inventory_items', 'quantity_on_hand', { type: 'numeric(10,2)' });
  pgm.alterColumn('inventory_items', 'low_stock_threshold', { type: 'numeric(10,2)' });
};
