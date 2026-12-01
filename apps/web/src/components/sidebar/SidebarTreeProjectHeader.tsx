/** A project's name above its families in the threads tree. The list is not collapsible. */
export function SidebarTreeProjectHeader(props: { name: string }) {
  return (
    <li className="list-none pt-1.25 font-mono text-(length:--threads-tree-font-size) leading-(--threads-tree-line-height) text-(--threads-tree-project)">
      <h3 className="truncate px-0.5 font-normal">{props.name}</h3>
    </li>
  );
}
