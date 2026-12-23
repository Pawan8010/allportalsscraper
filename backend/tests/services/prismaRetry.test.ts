import { isTransientDbError, withDbRetry } from "../../src/services/prisma";

describe("database retry", () => {
  it("recognises connection failures, not data errors", () => {
    expect(isTransientDbError({ code: "P1001", message: "Can't reach database server at 127.0.0.1:5433" })).toBe(true);
    expect(isTransientDbError(new Error("Timed out fetching a new connection from the connection pool"))).toBe(true);
    expect(isTransientDbError({ code: "P2002", message: "Unique constraint failed" })).toBe(false);
  });

  it("retries a transient failure and gives up on a real one", async () => {
    const flaky = jest.fn().mockRejectedValueOnce({ code: "P1001" }).mockResolvedValueOnce("saved");
    await expect(withDbRetry(flaky, 3, 1)).resolves.toBe("saved");
    expect(flaky).toHaveBeenCalledTimes(2);

    const broken = jest.fn().mockRejectedValue({ code: "P2002" });
    await expect(withDbRetry(broken, 3, 1)).rejects.toEqual({ code: "P2002" });
    expect(broken).toHaveBeenCalledTimes(1);

    const down = jest.fn().mockRejectedValue({ code: "P1001" });
    await expect(withDbRetry(down, 3, 1)).rejects.toEqual({ code: "P1001" });
    expect(down).toHaveBeenCalledTimes(3);
  });
});
