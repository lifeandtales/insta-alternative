const approved = value => value?.status === 'approved' && ['13_17', 'adult'].includes(value.range);

// Memory only: server RPC/RLS still authorizes every Community data request.
export function createCommunityAccessCache() {
    let cached, generation = 0;
    return {
        has(owner, verification) {
            return Boolean(owner && cached?.owner === owner && approved(verification) && cached.range === verification.range);
        },
        clear() { cached = null; generation++; },
        async read(owner, verification, fetchVerification) {
            if (this.has(owner, verification)) return verification;
            const requestGeneration = generation;
            const result = await fetchVerification();
            if (requestGeneration === generation) cached = approved(result) ? { owner, range: result.range } : null;
            return result;
        },
    };
}
