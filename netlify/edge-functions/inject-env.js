// Netlify Edge Function to inject environment variables into HTML
export default async (request, context) => {
  const url = new URL(request.url);
  
  // Only process HTML pages
  const isHtmlPage = url.pathname.endsWith('.html') || url.pathname === '/';
  if (!isHtmlPage) {
    return; // Let the request pass through unchanged
  }

  // Get the original response
  const response = await context.next();
  
  // Check if it's an HTML response
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) {
    return response; // Return the original response if not HTML
  }

  // Get the HTML content
  const originalHtml = await response.text();
  
  // 边缘运行时没有 window，用 Web Crypto 算 sha256(密码)
  const password = Netlify.env.get('PASSWORD') || '';
  let passwordHash = '';
  if (password) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(password));
    passwordHash = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // 页面里只剩 <meta name="veliora-password-hash" content="{{PASSWORD}}"> 一处占位符
  const modifiedHtml = originalHtml.replace('content="{{PASSWORD}}"', `content="${passwordHash}"`);
  
  // Create a new response with the modified HTML
  return new Response(modifiedHtml, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
};

export const config = {
  path: ["/*"]
};
