import { describe, expect, it } from "vitest";
import { D } from "../src/modules/shared";
import { commercialLine, exactOrderAmount, orderLineAmount, orderLineSchema } from "../src/modules/procurement";

describe("importes de OC sin política de redondeo implícita", () => {
  it("respeta la base de presentación y conserva precisión de Decimal", () => {
    const amount = (
      quantity: string,
      unitPrice: string,
      baseQuantity: string,
    ) =>
      exactOrderAmount({
        quantity: D(quantity),
        unitPrice: D(unitPrice),
        baseQuantity: D(baseQuantity),
      });
    expect(amount("15", "120", "10")?.toFixed()).toBe("180");
    expect(amount("0.00000001", "1", "1")?.toFixed()).toBe("0.00000001");
    expect(
      amount("9999999999999999", "9999999999999999.99999999", "1")?.toFixed(),
    ).toBe("99999999999999989999999900000000.00000001");
    expect(amount("1", "1", "3")).toBeNull();
    expect(amount("0.00000001", "0.1", "1")).toBeNull();
    expect(amount("5", "0", "3")?.toFixed()).toBe("0");
  });
});

it("distingue precio pendiente y cero explícito sin cambiar las cotizaciones", () => {
  const line = { materialId: "material", quantity: "3", baseQuantity: "1" };
  expect(orderLineSchema.safeParse(line).success).toBe(true);
  expect(orderLineSchema.safeParse({ ...line, unitPrice: null }).success).toBe(true);
  expect(orderLineSchema.safeParse({ ...line, unitPrice: "" }).success).toBe(false);
  expect(commercialLine.safeParse(line).success).toBe(false);
  expect(commercialLine.safeParse({ ...line, unitPrice: null }).success).toBe(false);
  expect(commercialLine.safeParse({ ...line, unitPrice: "0" }).success).toBe(true);
  const quantity = { quantity: D(3), baseQuantity: D(1) };
  expect(orderLineAmount(quantity, null, true)).toBeNull();
  expect(orderLineAmount(quantity, D(0), true)?.toFixed()).toBe("0");
});
