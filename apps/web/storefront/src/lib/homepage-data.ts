import { api } from "./api";
import { featuredProduct } from "./catalogue/featured-product";
import type { StorefrontApi } from "./api/types";

/** Load the homepage's existing API responses once and promote only a published product already in the result. */
export async function loadHomepageData(client: StorefrontApi = api()) {
  const [categories, newIn, all] = await Promise.all([
    client.listCategories(),
    client.listProducts({ sort: "newest", limit: 4 }),
    client.listProducts({ limit: 100 }),
  ]);
  return { categories, newIn, all, heroProduct: featuredProduct(newIn.data) };
}
