const {test, expect} = require('@playwright/test');

const favorites = [
    {issue: 'OPS-12', title: 'Meetings and communication'},
    {issue: 'DEMO-102', title: 'A deliberately long issue title to verify truncation'}
];
const pageErrors = new WeakMap();

test.beforeEach(async ({page}) => {
    const errors = [];
    pageErrors.set(page, errors);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'http://127.0.0.1:4173' || route.request().method() !== 'GET') {
            errors.push(`Unexpected network access: ${route.request().method()} ${url}`);
            return route.abort();
        }
        return route.continue();
    });
    await page.goto('/');
    await page.evaluate(() => window.playground.ready);
});

test.afterEach(async ({page}) => {
    expect(pageErrors.get(page)).toEqual([]);
});

const checkVisible = async (page, selectors) => {
    for (const selector of selectors) {
        const matches = page.locator(selector);
        expect(await matches.count(), selector).toBeGreaterThan(0);
        for (const locator of await matches.all()) {
            await expect(locator).toBeVisible();
            const box = await locator.boundingBox();
            const viewport = page.viewportSize();
            expect(box.x, selector).toBeGreaterThanOrEqual(0);
            expect(box.y, selector).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width, selector).toBeLessThanOrEqual(viewport.width);
            expect(box.y + box.height, selector).toBeLessThanOrEqual(viewport.height);
        }
    }
};

const activate = async (page, selector, hasTouch) => {
    if (hasTouch) await page.locator(selector).tap();
    else await page.locator(selector).click();
};

test('timer controls and recovery remain usable', async ({page, hasTouch}) => {
    await checkVisible(page, ['#jira-direct-timer', '[data-start]', '[data-minutes]', '[data-manual]']);
    await activate(page, '[data-start]', hasTouch);
    await page.evaluate(() => {
        window.playground.advance(125000);
        window.playground.failure('after');
    });
    await expect(page.locator('[data-clock]')).toHaveText('00:02:05');
    await activate(page, '[data-stop]', hasTouch);
    await expect(page.locator('[data-save]')).toBeVisible();
    await checkVisible(page, ['#jira-direct-timer', '[data-save]', '[data-error]']);
    await activate(page, '[data-save]', hasTouch);
    await expect(page.locator('[data-toast="saved"]')).toBeVisible();
    expect(await page.evaluate(() => window.playground.posts().length)).toBe(1);
});

test('favorites, search and AUTO settings fit and work', async ({page, hasTouch}) => {
    await page.evaluate(favorites => window.playground.reset({favorites}), favorites);
    await activate(page, '[data-fav-open]', hasTouch);
    await checkVisible(page, ['#jira-direct-timer', '[data-fav-add]', '[data-fav-row]']);
    await activate(page, '[data-fav-add]', hasTouch);
    await page.locator('[data-fav-search]').fill('review');
    await expect(page.locator('[data-fav-issue]')).toHaveCount(2);
    await checkVisible(page, ['[data-fav-search]', '[data-fav-results]']);
    await activate(page, '[data-fav-results] [data-fav-issue="OPS-140"] [data-fav-pin]', hasTouch);
    await expect(page.locator('[data-fav-list] [data-fav-row]')).toHaveCount(3);
    await page.locator('[data-fav-list] [data-fav-issue="OPS-12"] [data-fav-minutes-input]').fill('5');
    await activate(page, '[data-fav-list] [data-fav-issue="OPS-12"] [data-fav-minutes-save]', hasTouch);
    await expect.poll(() => page.evaluate(() => window.playground.posts().length)).toBe(1);
    expect(await page.evaluate(() => window.playground.posts()[0].issue)).toBe('OPS-12');
    await activate(page, '[data-fav-close]', hasTouch);
    await activate(page, '[data-auto-open]', hasTouch);
    await checkVisible(page, ['[data-auto-settings]', '[data-auto-enabled]', '[data-auto-save]']);
    await activate(page, '[data-auto-enabled]', hasTouch);
    await activate(page, '[data-auto-save]', hasTouch);
    await expect(page.locator('[data-auto-open]')).toHaveAttribute('data-state', 'on');
});

test('invalid minutes show an error without a worklog', async ({page, hasTouch}) => {
    await page.locator('[data-minutes]').fill('-5');
    await activate(page, '[data-manual]', hasTouch);
    await expect(page.locator('[data-error]')).not.toBeEmpty();
    await checkVisible(page, ['#jira-direct-timer', '[data-error]', '[data-manual]']);
    expect(await page.evaluate(() => window.playground.posts().length)).toBe(0);
    await page.locator('[data-minutes]').fill('5');
    await activate(page, '[data-manual]', hasTouch);
    await expect(page.locator('[data-toast="saved"]')).toBeVisible();
    expect(await page.evaluate(() => window.playground.posts().length)).toBe(1);
});
