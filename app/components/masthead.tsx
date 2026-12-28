/* eslint-disable @next/next/no-img-element */
import Link from 'next/link';

export function Masthead() {
	return (
		<header className='masthead'>
			<h1 className='masthead-title'>
				<Link href='/'>
					<img src='/logo.svg' alt='' width={64} height={54} fetchPriority='high' />
					mostlywords
				</Link>
			</h1>
		</header>
	);
}
