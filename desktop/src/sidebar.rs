//! The Threads list's order: date group labels as the service names them (`when`), and only the
//! first few threads until the owner asks for all of them.

/// Threads shown before "Show all".
pub const FIRST: usize = 9;

#[derive(Debug, PartialEq)]
pub enum Item<'a> {
    /// A date group's label (Today, Yesterday, This week, Earlier).
    Group(&'a str),
    /// The thread at this index.
    Row(usize),
}

/// The list's items for threads whose groups are `whens` (most recent first), and whether some
/// are left out. A label comes before each run of threads in a new group; threads the service
/// gave no group to (an older service) get none.
pub fn layout<'a>(whens: &[Option<&'a str>], all: bool) -> (Vec<Item<'a>>, bool) {
    let shown = if all { whens.len() } else { whens.len().min(FIRST) };
    let mut items = Vec::with_capacity(shown + 4);
    let mut last: Option<&str> = None;
    for (i, when) in whens.iter().take(shown).enumerate() {
        if let Some(w) = *when
            && last != Some(w)
        {
            items.push(Item::Group(w));
        }
        last = *when;
        items.push(Item::Row(i));
    }
    (items, whens.len() > FIRST)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_each_group_once_and_stops_at_nine() {
        let whens: Vec<Option<&str>> = [["Today"; 4], ["Yesterday"; 4], ["This week"; 4]].concat().into_iter().map(Some).collect();
        let (items, more) = layout(&whens, false);
        assert!(more);
        assert_eq!(items.iter().filter(|i| matches!(i, Item::Row(_))).count(), 9);
        assert_eq!(items[0], Item::Group("Today"));
        assert_eq!(items[5], Item::Group("Yesterday"));
        assert_eq!(items[10], Item::Group("This week"));
        assert_eq!(items.len(), 12);
        assert_eq!(items.last(), Some(&Item::Row(8)));
    }

    #[test]
    fn show_all_lists_every_thread() {
        let whens: Vec<Option<&str>> = (0..14).map(|i| Some(if i < 2 { "Today" } else { "Earlier" })).collect();
        let (items, more) = layout(&whens, true);
        assert!(more, "Show fewer stays while there are more than nine");
        assert_eq!(items.iter().filter(|i| matches!(i, Item::Row(_))).count(), 14);
        assert_eq!(items.iter().filter(|i| matches!(i, Item::Group(_))).count(), 2);
    }

    #[test]
    fn few_threads_need_no_button_and_no_group_means_no_label() {
        let (items, more) = layout(&[None, None, None], false);
        assert!(!more);
        assert_eq!(items, vec![Item::Row(0), Item::Row(1), Item::Row(2)]);
    }
}
