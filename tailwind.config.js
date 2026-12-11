/** @type {import('tailwindcss').Config} */
module.exports = {
    content: [
        './public/index.html',
        './public/js/**/*.js',
        './web_dashboard/views/**/*.html',
        './web_dashboard/server.js'
    ],
    theme: {
        extend: {}
    },
    plugins: []
};
