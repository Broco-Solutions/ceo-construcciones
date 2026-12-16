import { describe, expect, it, vi } from "vitest";
import { Role } from "@prisma/client";
import {
  assertOrigin,
  cookieToken,
  hashPassword,
  requireRoles,
  sessionCookie,
  sessionHash,
  verifyPassword,
} from "../src/core/auth";

describe("seguridad de credenciales y cookies", () => {
  it("hashes salted independently and verifies valid/invalid passwords", async () => {
    const first = await hashPassword("una-clave-segura-de-prueba");
    const second = await hashPassword("una-clave-segura-de-prueba");
    expect(first).not.toBe(second);
    expect(await verifyPassword("una-clave-segura-de-prueba", first)).toBe(
      true,
    );
    expect(await verifyPassword("clave-equivocada", first)).toBe(false);
    expect(await verifyPassword("clave-equivocada", "invalid")).toBe(false);
    await expect(hashPassword("corta")).rejects.toMatchObject({ status: 400 });
  });
  it("accepts the authorized eight-character boundary and keeps lower/upper limits", async () => {
    for (const length of [8, 9, 11, 128]) {
      const value = "x".repeat(length);
      const encoded = await hashPassword(value);
      expect(await verifyPassword(value, encoded)).toBe(true);
    }
    for (const length of [0, 7, 129])
      await expect(hashPassword("x".repeat(length))).rejects.toMatchObject({ status: 400 });
  });
  it("rejects forbidden roles and admits explicitly listed roles", () => {
    expect(() =>
      requireRoles(
        { id: "u", role: Role.JEFE_OBRA },
        Role.GERENCIA,
        Role.COMPRAS,
      ),
    ).toThrow();
    expect(() =>
      requireRoles(
        { id: "u", role: Role.COMPRAS },
        Role.GERENCIA,
        Role.COMPRAS,
      ),
    ).not.toThrow();
  });
  it("protects cookie from script access and stores only token digest", () => {
    expect(sessionCookie("a".repeat(64))).toContain(
      "HttpOnly; SameSite=Lax; Path=/",
    );
    expect(sessionHash("a".repeat(64))).toHaveLength(64);
    expect(sessionHash("a".repeat(64))).not.toBe("a".repeat(64));
    expect(
      cookieToken(
        new Request("http://localhost", {
          headers: { cookie: "ceo_session=bad" },
        }),
      ),
    ).toBeUndefined();
  });
  it("sets a maximum of 12 hours and keeps Secure and logout attributes", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(sessionCookie("a".repeat(64))).toMatch(
        /; HttpOnly; SameSite=Lax; Path=\/; Max-Age=43200; Secure$/,
      );
      expect(sessionCookie("", 0)).toMatch(/; Max-Age=0; Secure$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("requires exact Origin on mutations without trusting host forwarding", () => {
    const origin = process.env.APP_ORIGIN ?? "http://localhost";
    expect(() =>
      assertOrigin(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { origin },
        }),
      ),
    ).not.toThrow();
    expect(() =>
      assertOrigin(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { origin: "https://attacker.invalid" },
        }),
      ),
    ).toThrow();
    expect(() =>
      assertOrigin(
        new Request("http://localhost/api/v1/auth/login", { method: "POST" }),
      ),
    ).toThrow();
  });
});
