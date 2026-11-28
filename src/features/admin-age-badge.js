const ageLabels = new Map([
    ['under_13', ['U13', 'Under 13']],
    ['13_17', ['13–17', 'Ages 13–17']],
    ['adult', ['18+', '18 or older']],
]);

export async function appendAdminAgeBadge(client, profileId, username) {
    try {
        const { data, error } = await client.rpc('admin_profile_age', { target: profileId });
        if (error || !username.isConnected || !['self_reported', 'verified'].includes(data?.source)) return;
        const labels = ageLabels.get(data.range);
        if (!labels) return;
        const [short, full] = labels;
        const badge = document.createElement('span');
        badge.className = 'admin-age-badge';
        badge.dataset.ageRange = data.range;
        const source = data.source === 'verified' ? 'verified' : 'self-reported';
        badge.textContent = `${short} · ${source}`;
        badge.title = `${full} (${source})`;
        badge.setAttribute('role', 'img');
        badge.setAttribute('aria-label', badge.title);
        username.append(' ', badge);
    } catch {
        // The profile can still be reviewed when age information is unavailable.
    }
}
