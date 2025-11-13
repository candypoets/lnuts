export function constructClaimEvent(alias, pubkey, mintUrl, relays) {
    if (!/^[a-zA-Z0-9_]{1,30}$/.test(alias)) {
        throw new Error("Alias must be 1-30 characters, alphanumeric and underscores only");
    }
    const finalMintUrl = mintUrl;
    const finalRelays = relays;
    const claimEvent = {
        kind: 9322,
        pubkey,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
            ["mint", finalMintUrl],
            ...(finalRelays ? finalRelays.map((r) => ["r", r]) : []),
        ],
        content: JSON.stringify({
            alias: alias,
        }),
    };
    return claimEvent;
}
export async function postClaimEvent(event, domain) {
    const finalDomain = domain;
    try {
        const response = await fetch(`https://${finalDomain}/api/claims`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify(event),
        });
        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`HTTP error! status: ${response.status}, message: ${errorText}`);
        }
        return (await response.json());
    }
    catch (error) {
        console.error("Failed to post claim event:", error);
        throw new Error(`Failed to post claim event: ${error.message}`);
    }
}
