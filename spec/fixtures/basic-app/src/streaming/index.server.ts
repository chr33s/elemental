function wait(milliseconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

// Critical data is awaited; slow data is returned as promises so the shell
// flushes immediately and each region streams in when it settles.
export async function loader() {
	return {
		forecast: wait(600).then(() => ["Mon: sun", "Tue: rain", "Wed: wind"]),
		headline: "Out-of-order streaming",
		outage: wait(300).then(() => {
			throw new Error("Inventory service unavailable");
		}),
		stats: wait(150).then(() => ({ visitors: 42 })),
	};
}
