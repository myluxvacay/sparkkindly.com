// Family Hub Phase 2.9 — the starter pack: 50 genuinely common family meals, each
// with the ingredient list a shopper would actually need to buy. Seeded lazily into
// every circle as ordinary favourites (see ensureStarterMeals in loops.ts).
//
// List discipline (owner's rule, Dec 2 2026): ingredients are what you would put on
// a shopping list for the meal — true pantry staples a home is assumed to have
// (salt, pepper, cooking oil) are deliberately OUT. 4–10 items per meal, short item
// names, an optional short note inside the string ("Eggs (a dozen)") where it helps.
// Titles must stay unique — a test pins the count at exactly 50 and rejects
// duplicate titles, so adding a meal here is a deliberate product decision.
export type StarterMeal = { title: string; ingredients: string[] };

export const STARTER_MEALS: StarterMeal[] = [
  // ---- Breakfasts ----
  { title: 'Pancakes', ingredients: ['Plain flour', 'Eggs', 'Milk', 'Baking powder', 'Butter', 'Maple syrup'] },
  { title: 'French Toast', ingredients: ['Brioche bread', 'Eggs', 'Milk', 'Cinnamon', 'Butter', 'Maple syrup'] },
  { title: 'Scrambled Eggs on Toast', ingredients: ['Eggs', 'Bread', 'Butter', 'Milk', 'Chives'] },
  { title: 'Oatmeal with Berries', ingredients: ['Rolled oats', 'Milk', 'Blueberries', 'Honey', 'Bananas'] },
  { title: 'Waffles', ingredients: ['Waffle mix', 'Eggs', 'Milk', 'Butter', 'Strawberries', 'Whipped cream'] },
  { title: 'Breakfast Burritos', ingredients: ['Flour tortillas', 'Eggs', 'Cheddar cheese', 'Breakfast sausage', 'Bell peppers', 'Salsa'] },
  { title: 'Veggie Omelette', ingredients: ['Eggs', 'Bell peppers', 'Mushrooms', 'Spinach', 'Cheddar cheese', 'Cherry tomatoes'] },
  { title: 'Yoghurt Parfait', ingredients: ['Greek yoghurt', 'Granola', 'Strawberries', 'Blueberries', 'Honey'] },
  { title: 'Blueberry Muffins', ingredients: ['Plain flour', 'Blueberries', 'Eggs', 'Milk', 'Butter', 'Sugar', 'Baking powder'] },
  { title: 'Full English Breakfast', ingredients: ['Eggs', 'Back bacon', 'Pork sausages', 'Baked beans', 'Mushrooms', 'Tomatoes', 'Bread'] },

  // ---- Kid-favourite dinners ----
  { title: 'Spaghetti & Meatballs', ingredients: ['Spaghetti', 'Beef mince', 'Breadcrumbs', 'Eggs', 'Tinned tomatoes', 'Garlic', 'Parmesan'] },
  { title: 'Mac and Cheese', ingredients: ['Macaroni', 'Cheddar cheese', 'Milk', 'Butter', 'Plain flour'] },
  { title: 'Chicken Nuggets & Fries', ingredients: ['Chicken breast', 'Breadcrumbs', 'Eggs', 'Plain flour', 'Frozen fries', 'Ketchup'] },
  { title: 'Pizza Night', ingredients: ['Pizza bases', 'Passata', 'Mozzarella', 'Pepperoni', 'Bell peppers', 'Sweetcorn'] },
  { title: 'Beef Tacos', ingredients: ['Beef mince', 'Taco shells', 'Cheddar cheese', 'Lettuce', 'Tomatoes', 'Sour cream', 'Taco seasoning'] },
  { title: 'Chicken Quesadillas', ingredients: ['Flour tortillas', 'Chicken breast', 'Cheddar cheese', 'Bell peppers', 'Sour cream', 'Salsa'] },
  { title: 'Burgers', ingredients: ['Beef mince', 'Burger buns', 'Cheddar cheese', 'Lettuce', 'Tomatoes', 'Burger sauce'] },
  { title: 'Hot Dogs', ingredients: ['Hot dog sausages', 'Hot dog buns', 'Ketchup', 'Mustard', 'Onions', 'Frozen fries'] },
  { title: 'Grilled Cheese & Tomato Soup', ingredients: ['Bread', 'Cheddar cheese', 'Butter', 'Tinned tomato soup', 'Cream'] },
  { title: 'Chicken Fried Rice', ingredients: ['Rice', 'Chicken breast', 'Eggs', 'Frozen peas', 'Spring onions', 'Soy sauce', 'Carrots'] },
  { title: 'Stir-Fry Noodles', ingredients: ['Egg noodles', 'Chicken breast', 'Stir-fry vegetable mix', 'Soy sauce', 'Garlic', 'Ginger'] },
  { title: 'Butter Chicken', ingredients: ['Chicken thighs', 'Tinned tomatoes', 'Double cream', 'Butter', 'Garlic', 'Ginger', 'Garam masala', 'Basmati rice'] },
  { title: 'Chicken Biryani', ingredients: ['Basmati rice', 'Chicken thighs', 'Onions', 'Garlic', 'Ginger', 'Biryani masala', 'Natural yoghurt', 'Coriander'] },
  { title: 'Fish Fingers & Chips', ingredients: ['Fish fingers', 'Frozen chips', 'Frozen peas', 'Tartare sauce', 'Lemons'] },
  { title: 'Sausages & Mash', ingredients: ['Pork sausages', 'Potatoes', 'Milk', 'Butter', 'Frozen peas', 'Gravy granules'] },
  { title: 'Chicken Fajitas', ingredients: ['Chicken breast', 'Flour tortillas', 'Bell peppers', 'Onions', 'Fajita seasoning', 'Sour cream', 'Guacamole'] },

  // ---- Lunches & lighter meals ----
  { title: 'Tomato Pasta Bake', ingredients: ['Penne pasta', 'Passata', 'Mozzarella', 'Cheddar cheese', 'Garlic bread'] },
  { title: 'Tuna Pasta Bake', ingredients: ['Penne pasta', 'Tinned tuna', 'Sweetcorn', 'Cheddar cheese', 'Milk', 'Plain flour'] },
  { title: 'Chicken Soup', ingredients: ['Chicken breast', 'Carrots', 'Celery', 'Onions', 'Chicken stock cubes', 'Crusty bread rolls'] },
  { title: 'BLT Sandwiches', ingredients: ['Bread', 'Back bacon', 'Lettuce', 'Tomatoes', 'Mayonnaise'] },
  { title: 'Cheese & Ham Toasties', ingredients: ['Bread', 'Sliced ham', 'Cheddar cheese', 'Butter', 'Cherry tomatoes'] },
  { title: 'Egg Fried Rice', ingredients: ['Rice', 'Eggs', 'Frozen peas', 'Spring onions', 'Soy sauce', 'Sweetcorn'] },
  { title: 'Jacket Potatoes with Beans & Cheese', ingredients: ['Baking potatoes', 'Baked beans', 'Cheddar cheese', 'Butter', 'Sour cream'] },
  { title: 'Chicken Caesar Wraps', ingredients: ['Flour tortillas', 'Chicken breast', 'Romaine lettuce', 'Caesar dressing', 'Parmesan', 'Croutons'] },
  { title: 'Veggie Burgers', ingredients: ['Veggie burger patties', 'Burger buns', 'Lettuce', 'Tomatoes', 'Mayonnaise', 'Frozen fries'] },
  { title: 'Minestrone Soup', ingredients: ['Tinned tomatoes', 'Cannellini beans', 'Small pasta shapes', 'Carrots', 'Celery', 'Vegetable stock cubes', 'Crusty bread rolls'] },

  // ---- World dishes ----
  { title: 'Pad Thai-Style Noodles', ingredients: ['Rice noodles', 'Chicken breast', 'Eggs', 'Bean sprouts', 'Spring onions', 'Peanuts', 'Pad Thai sauce'] },
  { title: 'Burrito Bowls', ingredients: ['Rice', 'Chicken breast', 'Black beans', 'Sweetcorn', 'Avocados', 'Sour cream', 'Limes', 'Cheddar cheese'] },
  { title: 'Thai Chicken Curry & Rice', ingredients: ['Chicken thighs', 'Coconut milk', 'Thai curry paste', 'Basmati rice', 'Onions', 'Frozen peas'] },
  { title: 'Beef Chilli & Rice', ingredients: ['Beef mince', 'Kidney beans', 'Tinned tomatoes', 'Onions', 'Chilli seasoning', 'Rice', 'Sour cream'] },
  { title: 'Chicken Chow Mein', ingredients: ['Egg noodles', 'Chicken breast', 'Bean sprouts', 'Spring onions', 'Soy sauce', 'Cabbage'] },
  { title: 'Veggie Stir-Fry & Rice', ingredients: ['Stir-fry vegetable mix', 'Tofu', 'Soy sauce', 'Garlic', 'Ginger', 'Rice', 'Sweet chilli sauce'] },
  { title: 'Lasagne', ingredients: ['Lasagne sheets', 'Beef mince', 'Tinned tomatoes', 'Milk', 'Plain flour', 'Butter', 'Cheddar cheese', 'Onions'] },
  { title: 'Chicken Tikka Masala', ingredients: ['Chicken thighs', 'Tikka masala paste', 'Tinned tomatoes', 'Double cream', 'Basmati rice', 'Naan breads'] },
  { title: 'Prawn Fried Rice', ingredients: ['Rice', 'King prawns', 'Eggs', 'Frozen peas', 'Spring onions', 'Soy sauce'] },
  { title: 'Veggie Fajitas', ingredients: ['Flour tortillas', 'Bell peppers', 'Onions', 'Mushrooms', 'Fajita seasoning', 'Guacamole', 'Sour cream'] },
  { title: 'Teriyaki Chicken & Rice', ingredients: ['Chicken thighs', 'Teriyaki sauce', 'Rice', 'Broccoli', 'Sesame seeds', 'Spring onions'] },
  { title: 'Meatball Subs', ingredients: ['Ready-made meatballs', 'Sub rolls', 'Passata', 'Mozzarella', 'Mixed salad leaves'] },
  { title: "Shepherd's Pie", ingredients: ['Lamb mince', 'Potatoes', 'Onions', 'Carrots', 'Frozen peas', 'Gravy granules', 'Milk'] },
  { title: 'Shakshuka & Crusty Bread', ingredients: ['Eggs', 'Tinned tomatoes', 'Bell peppers', 'Onions', 'Feta', 'Crusty bread rolls', 'Smoked paprika'] },
];
