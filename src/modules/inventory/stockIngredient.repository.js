/**
 * Queries behind "stock items are the recipe ingredients"
 * (stockIngredient.service.js). Every function takes `db`, a transaction
 * client, because each change here commits together with the stock item's own
 * write.
 */

const RECIPE_TABLES = Object.freeze([
  'menu_item_ingredients',
  'menu_item_variant_ingredients',
  'modifier_option_ingredients',
  'shop_menu_item_ingredients',
]);

/** The ingredient this stock item feeds (earliest link, if old data left several). */
export async function findLinkedIngredientForItem(db, inventoryItemId) {
  const { rows } = await db.query(
    `SELECT i.id, i.name, i.unit, i.allergens, l.conversion_factor
     FROM ingredient_inventory_links l
     JOIN ingredients i ON i.id = l.ingredient_id
     WHERE l.inventory_item_id = $1
     ORDER BY l.created_at
     LIMIT 1`,
    [inventoryItemId]
  );
  return rows[0] ?? null;
}

/** Same name (any case) and recipe unit = the same ingredient, across every shop. */
export async function findIngredientByNameAndUnit(db, companyId, name, unit) {
  const { rows } = await db.query(
    `SELECT id, name, unit, allergens FROM ingredients
     WHERE company_id = $1 AND lower(name) = lower($2) AND unit = $3 AND deleted_at IS NULL
     ORDER BY created_at
     LIMIT 1`,
    [companyId, name, unit]
  );
  return rows[0] ?? null;
}

export async function createIngredient(db, companyId, { name, unit, allergens }) {
  const { rows } = await db.query(
    `INSERT INTO ingredients (company_id, name, unit, allergens)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, unit, allergens`,
    [companyId, name, unit, allergens ?? []]
  );
  return rows[0];
}

export async function updateIngredient(db, id, { name, unit, allergens }) {
  await db.query(
    `UPDATE ingredients
     SET name = COALESCE($2, name), unit = COALESCE($3, unit),
         allergens = COALESCE($4, allergens), updated_at = now()
     WHERE id = $1`,
    [id, name ?? null, unit ?? null, allergens ?? null]
  );
}

export async function retireIngredient(db, id) {
  await db.query(`UPDATE ingredients SET deleted_at = now(), updated_at = now() WHERE id = $1`, [id]);
}

/** The stock item already using this ingredient in this shop, other than `exceptItemId`. */
export async function findOtherItemLinkedInShop(db, shopId, ingredientId, exceptItemId) {
  const { rows } = await db.query(
    `SELECT ii.id, ii.name FROM ingredient_inventory_links l
     JOIN inventory_items ii ON ii.id = l.inventory_item_id
     WHERE l.shop_id = $1 AND l.ingredient_id = $2 AND l.inventory_item_id <> $3`,
    [shopId, ingredientId, exceptItemId]
  );
  return rows[0] ?? null;
}

export async function countOtherLinks(db, ingredientId, exceptItemId) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM ingredient_inventory_links l
     JOIN inventory_items ii ON ii.id = l.inventory_item_id AND ii.deleted_at IS NULL
     WHERE l.ingredient_id = $1 AND l.inventory_item_id <> $2`,
    [ingredientId, exceptItemId]
  );
  return rows[0].n;
}

export async function isUsedInAnyRecipe(db, ingredientId) {
  const checks = RECIPE_TABLES.map((t) => `EXISTS (SELECT 1 FROM ${t} WHERE ingredient_id = $1)`);
  const { rows } = await db.query(`SELECT (${checks.join(' OR ')}) AS used`, [ingredientId]);
  return rows[0].used;
}

export async function insertLink(db, shopId, ingredientId, inventoryItemId, conversionFactor) {
  await db.query(
    `INSERT INTO ingredient_inventory_links (shop_id, ingredient_id, inventory_item_id, conversion_factor)
     VALUES ($1, $2, $3, $4)`,
    [shopId, ingredientId, inventoryItemId, conversionFactor]
  );
}

export async function setLinkFactor(db, ingredientId, inventoryItemId, conversionFactor) {
  await db.query(
    `UPDATE ingredient_inventory_links SET conversion_factor = $3, updated_at = now()
     WHERE ingredient_id = $1 AND inventory_item_id = $2`,
    [ingredientId, inventoryItemId, conversionFactor]
  );
}

export async function deleteLinksForItem(db, inventoryItemId) {
  const { rows } = await db.query(
    `DELETE FROM ingredient_inventory_links WHERE inventory_item_id = $1 RETURNING ingredient_id`,
    [inventoryItemId]
  );
  return rows.map((r) => r.ingredient_id);
}

/** inventory item id -> { ingredientId, allergens }, for adding both to item responses. */
export async function findIngredientsForItems(db, inventoryItemIds) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (l.inventory_item_id) l.inventory_item_id, i.id, i.allergens
     FROM ingredient_inventory_links l
     JOIN ingredients i ON i.id = l.ingredient_id AND i.deleted_at IS NULL
     WHERE l.inventory_item_id = ANY($1::uuid[])
     ORDER BY l.inventory_item_id, l.created_at`,
    [inventoryItemIds]
  );
  return new Map(rows.map((r) => [r.inventory_item_id, { ingredientId: r.id, allergens: r.allergens }]));
}
