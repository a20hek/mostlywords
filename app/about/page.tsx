import type { Metadata } from "next";
import { Masthead } from "../components/masthead";

export const metadata: Metadata = { title: "About — mostlywords" };

export default function About() {
  return (
    <main className="page page-article">
      <Masthead />

      <article>
        <header className="article-header mb-10">
          <h1 className="article-title">About</h1>
        </header>

        <div className="article-body">
          <p>
            Opening a good article online usually means dealing with a lot of stuff that has nothing
            to do with the writing. Between the subscribe pop-ups, sticky headers, and comment
            sections, half the time you&rsquo;re fighting the page before you even finish the first
            paragraph.
          </p>
          <p>
            mostlywords takes a link, pulls out the writing, and sets it in one clean layout
            that&rsquo;s actually pleasant to read. You can read it right in the browser, or hit
            print if you&rsquo;d rather read on paper.
          </p>

          <h2>What kinds of links work</h2>
          <p>You can paste in most things you&rsquo;d actually sit down to read:</p>
          <ul>
            <li>
              <strong>Substack posts</strong>, whether they live on substack.com or a custom domain.
            </li>
            <li>
              <strong>X Articles</strong>, using the link to the post that shares the article.
            </li>
            <li>
              <strong>Blogs, essays, and articles</strong> from around the web. As long as it&rsquo;s
              a public page with an article on it, it should work.
            </li>
          </ul>
        </div>
      </article>
    </main>
  );
}
