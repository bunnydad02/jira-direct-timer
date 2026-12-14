const {defineConfig, devices} = require('@playwright/test');

const {defaultBrowserType, ...iphone} = devices['iPhone 14'];

module.exports = defineConfig({
    testDir: './tests',
    testMatch: '*.spec.cjs',
    fullyParallel: true,
    workers: 2,
    projects: [
        {name: 'desktop'},
        {name: 'iphone-14', use: iphone},
        {name: 'half-full-hd', use: {viewport: {width: 960, height: 1080}}}
    ],
    use: {
        baseURL: 'http://127.0.0.1:4173',
        browserName: 'chromium',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure'
    },
    webServer: {
        command: 'node tests/server.cjs',
        url: 'http://127.0.0.1:4173',
        reuseExistingServer: false
    }
});
