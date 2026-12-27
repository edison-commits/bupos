"use client";

import type { ComponentProps } from "react";

import { SellScreen } from "./sell-screen";
import { useRegisterCatalog } from "./use-register-catalog";

type Props = Omit<ComponentProps<typeof SellScreen>, "products" | "variants" | "inventory" | "catalogStatus"> & {
  renderedAt: string;
};

/** The live sell screen. The page sends everything but the items, which load here. */
export function RegisterSellScreen({ renderedAt, ...props }: Props) {
  const { products, variants, inventory, ...status } = useRegisterCatalog(
    props.employee.organizationId,
    props.location.id,
    renderedAt,
  );
  return (
    <SellScreen {...props} products={products} variants={variants} inventory={inventory} catalogStatus={status} />
  );
}
