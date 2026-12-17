/** @type {import('tailwindcss').Config} */
module.exports = {
    // Every file that can contain a utility class. The sign-in page carries the
    // most, including arbitrary values like bg-[#232a33], so it has to be here.
    content: [
        './public/index.html',
        './public/js/**/*.js',
        './web_dashboard/views/**/*.html',
        './web_dashboard/server.js'
    ],
    theme: { extend: {} },
    plugins: []
};
