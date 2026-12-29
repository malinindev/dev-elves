# The task list: filter, sort and load by pages

## Requirements

- **R1.** The list is filtered by status, by person, and by a text that the title contains, without regard to case and to spaces around the text. Filters add up: a task has to pass them all.
- **R2.** The filter by person has the choice "nobody": tasks without a person.
- **R3.** The list is sorted by due date, by title or by the time of creation, up or down. Titles are compared without regard to case.
- **R4.** Tasks without a due date come last when the list is sorted by due date, both up and down.
- **R5.** Tasks that are equal in the order are sorted by their number, lower first, both up and down.
- **R6.** The list loads 50 tasks at a time, or as many as the caller asks for, 1 to 100. Each page says whether there are more.
- **R7.** Loading page after page gives each task of the list once, in the order of the list.
- **R8.** A task that is added or deleted while a person loads pages does not make another task appear twice or go missing.
- **R9.** Together with the first page comes the number of all tasks that pass the filters.
- **R10.** The place to go on from is an opaque string. One that cannot be read, or that belongs to another sort order, is refused.

## Acceptance examples

- **AE1.** Three tasks are due on the same day. Loaded one by one, they come by their numbers.
- **AE2.** Sorted by due date down, the task with the latest date is first and the tasks without a date are at the end.
